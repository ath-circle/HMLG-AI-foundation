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
  root.innerHTML = `<div class="mback" data-act="modal-bg"><div class="modal${v.wide ? ' wide' : ''}${v.wide === 'xl' ? ' xl' : ''}" role="dialog" aria-modal="true" aria-label="${esc(v.plain || v.title)}">
    <div class="mh"><h2>${v.title}</h2><button class="ib" data-act="modal-close" aria-label="关闭">${ic('x')}</button></div>
    <div class="mb">${v.body}</div>${v.foot ? `<div class="mf">${v.foot}</div>` : ''}</div></div>`;
  document.body.classList.add('modal-open');
  $$('.ed textarea', root).forEach(autosize);
  const f = $('[data-autofocus]', root);
  if (f) f.focus();
}

/* ---------- scope ---------- */
function scopeSumHTML(m) {
  return m.sel.length ? `已选 ${m.sel.length} 个：` + m.sel.map(s => `<span class="wl"><i class="dot ok"></i>${esc(s)}</span>`).join('') : '<span class="mut">还没有选 —— 不选的话，这个 prompt 不适用于任何类目。</span>';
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
  return [['All', 'All · 兜底'], ['Category', 'Categories'], ['Item Type', 'Item Types']].map(([lv, name]) => {
    const list = items.filter(t => t.level === lv);
    if (!list.length) return '';
    return `<div class="sg"><div class="sgh">${name} <span class="count">${list.length}</span></div>${list.map(t => {
      const on = m.sel.includes(t.scope), cl = claims[t.scope];
      return `<label class="sopt${on ? ' on' : ''}"><input type="checkbox" data-ch="scope-pick" data-v="${esc(t.scope)}" ${on ? 'checked' : ''}><span class="sn">${esc(t.scope)}</span><span class="sc">${fmt(t.products)} 个产品</span>${cl ? `<span class="badge warn" title="同一个 marketplace 里，这个 scope 已经被别的模板占用">已被 ${esc(cl.join('、'))} 占用</span>` : ''}</label>`;
    }).join('')}</div>`;
  }).join('') || '<div class="empty-s">没有匹配的类目。</div>';
}

/* ---------- whitelist picker ---------- */
function wlListHTML(m) {
  const all = m.kind === 'facts' ? DATA.facts : DATA.attrs;
  const q = m.q.trim().toLowerCase();
  return all.filter(n => !q || n.includes(q)).map(n => {
    const on = m.sel.includes(n);
    return `<label class="sopt${on ? ' on' : ''}"><input type="checkbox" data-ch="wl-pick" data-v="${esc(n)}" ${on ? 'checked' : ''}><span class="sn mono">${esc(n)}</span></label>`;
  }).join('') || '<div class="empty-s">没有匹配的字段。</div>';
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
  if (!groups.length) return '<div class="empty-s">没有可复制的格子。试试勾上「也显示其它位置的格子」，或换个关键词。</div>';
  return groups.map(g => {
    const allOn = g.items.every(it => m.sel.includes(it.key));
    const test = !isProd(g.U.marketplace);
    return `<div class="cg"><div class="cgh"><label class="chk"><input type="checkbox" data-ch="copy-all" data-tid="${g.U.id}" ${allOn ? 'checked' : ''} ${m.replaceId ? 'disabled' : ''}><b>${esc(g.U.name)}</b></label>
        <span class="badge ${test ? 'test' : 'prod'}">${test ? '测试' : '生产'}</span><span class="mut sm">${g.items.length} 格${g.U.base === T.base ? ' · 同一个 marketplace' : ''}</span></div>
      ${g.items.map(it => `<label class="copyi${m.sel.includes(it.key) ? ' on' : ''}"><input type="${m.replaceId ? 'radio' : 'checkbox'}" name="copy-pick" data-ch="copy-pick" data-key="${esc(it.key)}" ${m.sel.includes(it.key) ? 'checked' : ''}>
        <div class="ci-b"><div class="ci-t"><b>${it.cell.title ? '# ' + esc(it.cell.title) : '（无标题）'}</b>${m.all || it.st !== m.stage || it.pos !== m.pos ? `<span class="badge">${whereLabel(it.st, it.pos)}</span>` : ''}${it.dup ? '<span class="badge warn" title="这个模板里已经有同名的格子">本模板已有同名</span>' : ''}<span class="mut sm">${fmt(it.text.length)} 字符</span></div>
          <div class="ci-p">${esc(it.text.replace(/\s+/g, ' ').slice(0, 200))}</div></div></label>`).join('')}</div>`;
  }).join('');
}
function copyFootHTML(m) {
  const T = byId(m.tid);
  const sel = copySelected(m);
  const otherBases = Array.from(new Set(sel.filter(x => x.U.base !== T.base).map(x => dispName(x.U.base))));
  const anyDup = sel.some(x => x.dup);
  return `${otherBases.length ? `<label class="chk"><input type="checkbox" data-ch="copy-rename" ${m.rename ? 'checked' : ''}>把文字里的「${esc(otherBases.join('」「'))}」换成「${esc(dispName(T.base))}」</label>` : ''}
    ${anyDup && !m.replaceId ? `<span class="dupchoice">遇到同名格子：<label class="radio${m.dup === 'both' ? ' on' : ''}"><input type="radio" name="copy-dup" data-ch="copy-dup" value="both" ${m.dup === 'both' ? 'checked' : ''}>保留两份</label><label class="radio${m.dup === 'replace' ? ' on' : ''}"><input type="radio" name="copy-dup" data-ch="copy-dup" value="replace" ${m.dup === 'replace' ? 'checked' : ''}>用所选的替换</label></span>` : ''}`;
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
  if (!suf) return '请填一个后缀';
  if (!/^[A-Za-z0-9._-]+$/.test(suf)) return '后缀只能用字母、数字、点、下划线、短横线';
  const mp = T.base + '-' + suf;
  const used = S.tpls.find(x => x.marketplace === mp);
  if (used) return '「' + mp + '」已经被「' + used.name + '」使用';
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
        if (!o) items.push({ kind: 'cell', op: 'added', st, pos, cid: c.id, where, title: c.title || '(无标题)', a: '', b: ex(c.text) });
        else if (ex(o.text) !== ex(c.text) || o.enabled !== c.enabled) items.push({ kind: 'cell', op: 'modified', st, pos, cid: c.id, oid: o.id, where, title: c.title || '(无标题)', a: ex(o.text), b: ex(c.text), shared: soleBlock(o) ? soleBlock(o).name : null });
      }
      for (const o of theirs) {
        if (!mine.find(x => key(x) === key(o))) items.push({ kind: 'cell', op: 'removed', st, pos, oid: o.id, where: whereLabel(st, pos), title: o.title || '(无标题)', a: expandBlocksRaw(o.text), b: '' });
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
      if (get(T, path) !== get(base, path)) items.push({ kind: 'setting', op: 'modified', label, path, where: '设置', title: label + '（含变量）', a: get(base, path), b: get(T, path) });
    } else if (normField(label, a[label]) !== normField(label, b[label])) items.push({ kind: 'setting', op: 'modified', label, path, where: '设置', title: label, a: a[label], b: b[label] });
  }
  for (const st of ['c1', 'c2']) {
    if (st === 'c2' && (T.calls === 1 || base.calls === 1)) continue;
    if (limLines(T, st) !== limLines(base, st)) items.push({ kind: 'limits', op: 'modified', st, label: 'x', where: '设置', title: (st === 'c1' ? 'Call 1' : 'Call 2') + ' 长度 / 条数变量的值', a: limLines(base, st), b: limLines(T, st) });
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
  const miss = missingOptions(T);                // which of pm / gi / bt do not have this marketplace yet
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
  if (p.miss.includes('pm') && !S.caps.createOptions) return false;   // Airtable cannot create the option without the schema token
  if (p.drift && !m.ack) return false;
  if (p.prod && m.publish && m.confirm.trim() !== T.marketplace) return false;
  return true;
}

// a server error -> what to tell the person (and what to do about it)
function errorHint(e) {
  const b = (e && e.body) || {};
  switch (e && e.code) {
    case 'OPTION_MISSING': return 'Airtable 的 API 不能给下拉字段加选项。到 Airtable 的 Prompt Manager 里，给 Marketplace 手动加上选项（任意一格输入新值，选 Create），再回来推送；或者让管理员给函数配置 AIRTABLE_SCHEMA_TOKEN，以后就能自动创建。';
    case 'FIELD_NOT_WRITABLE': return '这个字段在 Airtable 里设了编辑权限，函数用的 token 写不了。到 Airtable 里放开「' + (b.field || '') + '」的编辑权限（谁可以编辑），或换一个有权限的 token。';
    case 'RECORD_GONE': return 'Airtable 里已经没有这一行了。刷新 Airtable 后，这个 prompt 会标成「Airtable 里已没有这一行」；再推送会新建一行。';
    case 'OTHERS_PENDING': return '同一个 marketplace 里这几行还勾着 Publish：' + ((b.rows || []).map(r => r.name).join('、')) + '。sync-prompts 会把它们一起发布，所以先让对应的人处理（或在 Airtable 里取消勾选），再试。';
    case 'INVALID': return (b.details || []).join('；');
    case 'NOT_ADMIN': return '只有 admin 账号能用这个页面。';
    case 'NOT_SIGNED_IN': return '登录已经过期，刷新页面重新登录。';
    default: return '';
  }
}

function pushStepsHTML(m) {
  return `<div class="steps">${m.steps.map(s => `<div class="step ${s.st}"><span class="si">${s.st === 'ok' ? ic('check') : s.st === 'run' ? ic('loader', 'spin') : s.st === 'err' ? ic('err') : '<i class="sd"></i>'}</span>
    <div><div class="sl">${esc(s.label)}</div>${s.note ? `<div class="sn2">${esc(s.note)}</div>` : ''}</div></div>`).join('')}</div>`;
}

/* ---------- link: numbers and lists -> variables ---------- */
const SRC_LABEL = { p: '文字', s: 'Schema', v: '校验', L: '变量' };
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
    conf += `<div class="cfo"><span class="mut sm">${b === 'min' ? '下限' : '上限'}采用：</span>${opts.map(w => `<label class="radio${pg.choices[b] === w ? ' on' : ''}"><input type="radio" name="cf-${i}-${b}" data-ch="link-pick" data-i="${i}" data-b="${b}" value="${w}" ${pg.choices[b] === w ? 'checked' : ''}>${SRC_LABEL[w]} <b>${pg.vals[b][w]}</b></label>`).join('')}</div>`;
  }
  return `<div class="lg${pg.on ? ' on' : ''}"><label class="lgh"><input type="checkbox" data-ch="link-group" data-i="${i}" ${pg.on ? 'checked' : ''}>
      <code>${esc(pg.field)}</code><span>${esc(M_LABEL[pg.metric] || pg.metric)}</span>
      <span class="lgv">${fields.map(w => `<span class="chip ${pg.conf.min || pg.conf.max ? 'w' : 'v'}">${SRC_LABEL[w]} ${esc(valOf(w))}</span>`).join('')}</span>
      ${pg.hasUnsup ? '<span class="badge warn" title="校验里的这个键代码不读，不会被改动">含不生效的校验键</span>' : ''}</label>${conf}</div>`;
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
  if (!cell) return '找不到这一格';
  if (hasBlockTokens(cell.text)) return '这一格里已经引用了共享块，先把它展开成文字。';
  if (m.kind === 'group' && !m.groupId) {
    if (!m.groupName.trim()) return '请给新分组起个名字';
    if (!/^[a-z0-9_]+$/.test(m.groupSlug || groupSlugOf(m.groupName))) return '分组代号只能用小写字母、数字、下划线（它会出现在共享块的名字里）';
  }
  if (!validBlockName(m.name)) return '名字格式：@call1·system_prompt·格子名·范围（4 段，小写字母 / 数字 / 下划线，用「·」分隔）';
  if (blockByName(m.name)) return '已经有一个叫这个名字的共享块';
  return '';
}
function shareMembersHTML(m) {
  const T = byId(m.tid);
  const cands = shareCandidates(m);
  const mine = cellIn(T, m.stage, m.pos, m.cellId);
  const head = `<div class="memb-w"><label class="memb on"><input type="checkbox" checked disabled><b>${esc(T.name)}</b><span class="badge ${isProd(T.marketplace) ? 'prod' : 'test'}">${isProd(T.marketplace) ? '生产' : '测试'}</span><span class="badge">当前</span><span class="mut sm">这一格的文字就是共享块的内容</span></label></div>`;
  if (!cands.length) return head + `<div class="empty-s">${m.kind === 'mp' ? '这个 marketplace 下没有别的 prompt 有同名的格子。' : '没有别的 prompt 有同名的格子。'}共享块先只有当前这一个 prompt 在用；以后在别的 prompt 里用「插入共享块…」加进去。</div>`;
  return head + cands.map(c => {
    const on = !!m.pick[c.U.id];
    const test = !isProd(c.U.marketplace);
    const state = c.already ? `<span class="badge blk">已经是共享块 ${esc(c.already.name)}</span>`
      : c.same ? '<span class="okt">✓ 文字一致</span>' : '<span class="badge warn">文字不一样 · 会被这一格覆盖</span>';
    const diff = !c.already && !c.same ? `<details class="memb-d"><summary>看差异</summary><div class="diff">${diffRender(diffLines(resolveVars(c.cell.text, c.U, m.stage), resolveVars(mine.text, T, m.stage)))}</div></details>` : '';
    return `<div class="memb-w"><label class="memb${on ? ' on' : ''}"><input type="checkbox" data-ch="share-pick" data-tid="${c.U.id}" ${on ? 'checked' : ''} ${c.already ? 'disabled' : ''}>
      <b>${esc(c.U.name)}</b><span class="badge ${test ? 'test' : 'prod'}">${test ? '测试' : '生产'}</span><span class="mut sm">${esc(c.U.marketplace)}</span>${state}</label>${diff}</div>`;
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
      <span class="mut sm">${esc(blockWhere(b))} · # ${esc(b.title || '无标题')} · ${tpls.length} 个 prompt${dirty ? ` · <span class="badt2">${dirty} 个待推送</span>` : ''}</span></button>`;
  };
  const mp = S.blocks.filter(b => b.kind === 'mp'), gp = S.blocks.filter(b => b.kind === 'group');
  return (mp.length ? `<div class="lib-h">跟着 marketplace <span class="count">${mp.length}</span></div>${mp.map(item).join('')}` : '')
    + (gp.length ? `<div class="lib-h">跟着分组 <span class="count">${gp.length}</span></div>${gp.map(item).join('')}` : '')
    + (!S.blocks.length ? '<div class="empty-s">还没有共享块。在任意一格底部点「设为共享块…」，或看「建议」。</div>' : '');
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
    return `<tr><td><b>${esc(u.T.name)}</b> <span class="mut">${u.T.code ? '#' + u.T.code : '新'}</span></td><td>${esc(whereLabel(u.stage, u.pos))} · # ${esc(u.cell.title || '')}${u.sole ? '' : ' <span class="badge">夹在文字中间</span>'}</td>
      <td><span class="stchip ${st.k}"><i class="dot ${st.k}"></i>${st.label}</span></td><td class="nw"><button class="btn xs" data-act="lib-goto" data-tid="${u.T.id}" data-cell="${u.cell.id}">打开这一格</button></td></tr>`;
  }).join('');
  const nDirty = tpls.filter(t => status(t).k === 'dirty').length;
  const cands = applyCandidates(b);
  const pickOf = c => ((m.applyPick || {})[b.id + ':' + c.U.id] !== undefined ? m.applyPick[b.id + ':' + c.U.id] : c.state === 'same' || c.state === 'none');
  const nPick = cands.filter(c => c.state !== 'other' && pickOf(c)).length;
  const STATE = { same: '<span class="okt">✓ 文字一致，直接换成引用</span>', diff: '<span class="badge warn">文字不一样 · 会被共享块覆盖</span>', none: '<span class="mut">没有这一格 · 会新加一格</span>', other: '<span class="badge blk">这一格已经是别的共享块</span>' };
  const applyHTML = cands.length ? `<div class="pb-h">${ic('plus')}范围内还没用上它的 prompt（${cands.length}）</div>
    <div class="mut sm">${esc(scopeLabel(b))}。选一些，一键把这个共享块放进去（可以用 Ctrl+Z 撤销）。</div>
    <div class="membs">${cands.map(c => `<div class="memb-w"><label class="memb${pickOf(c) ? ' on' : ''}"><input type="checkbox" data-ch="lib-apick" data-tid="${c.U.id}" ${pickOf(c) && c.state !== 'other' ? 'checked' : ''} ${c.state === 'other' ? 'disabled' : ''}>
        <b>${esc(c.U.name)}</b><span class="badge ${isProd(c.U.marketplace) ? 'prod' : 'test'}">${isProd(c.U.marketplace) ? '生产' : '测试'}</span>${STATE[c.state]}</label>${c.state === 'diff' ? `<details class="memb-d"><summary>看差异</summary><div class="diff">${diffRender(diffLines(b.pos === 'schema' ? schemaText(c.U, b.stage) : resolveVars(c.cell.text, c.U, b.stage), b.pos === 'schema' ? resolveLimitTokens(resolveBlock(b.name, c.U, b.stage), c.U, b.stage) : resolveBlock(b.name, c.U, b.stage)))}</div></details>` : ''}</div>`).join('')}</div>
    <div class="lib-acts"><button class="btn primary" data-act="lib-apply" ${nPick ? '' : 'disabled'}>${ic('link')}应用到所选（${nPick}）</button></div>` : '';
  return `${probs.length ? `<div class="bprob">${probs.map(p => `<div class="errline ${p.sev === 'error' ? '' : 'warn'}">${ic(p.sev === 'error' ? 'err' : 'warn')}${esc(p.text)}</div>`).join('')}</div>` : ''}
    <div class="pb-h">${ic('list')}用到它的 prompt（${tpls.length}）</div>
    <div class="tablewrap"><table class="lt"><thead><tr><th>Prompt</th><th>在哪一格</th><th>和 Airtable</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="mut">还没有任何 prompt 在用它。</td></tr>'}</tbody></table></div>
    ${applyHTML}
    ${pvT ? `<div class="pb-h">${ic('eye')}在「<select class="sel xs" data-ch="lib-pv">${tpls.map(t => `<option value="${t.id}"${t === pvT ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select>」里，它展开后是：</div>
      <pre class="pv-pre plain">${esc(resolveBlock(b.name, pvT, pvU.stage) == null ? '（这个 prompt 不在它的范围里）' : resolveBlock(b.name, pvT, pvU.stage))}</pre>` : ''}
    <div class="lib-acts"><button class="btn ${m.armPush ? 'primary' : ''}" data-act="lib-push-all" ${nDirty && !m.pushing ? '' : 'disabled'}>${m.pushing ? ic('loader', 'spin') + '正在推送…' : ic('upload') + (m.armPush ? '再点一次：确认推送 ' + nDirty + ' 个' : '把受影响的 ' + nDirty + ' 个一起推到 Airtable')}</button>
      <span class="sp"></span>
      <button class="btn danger${m.armDel ? ' arm' : ''}" data-act="lib-delete">${ic('trash')}${m.armDel ? '再点一次：确认删除' : '删除这个共享块'}</button></div>
    ${m.pushResult ? `<div class="pblock"><div class="pb-h">${ic('check')}刚才的批量推送：推了 ${m.pushResult.pushed.length} 个${m.pushResult.skipped.length ? '，跳过 ' + m.pushResult.skipped.length + ' 个' : ''}</div>${m.pushResult.skipped.map(([t, why]) => `<div class="mut sm">• ${esc(t.name)}：${esc(why)}</div>`).join('')}</div>` : ''}
    <div class="mut sm">推送只写 Airtable，不 Publish；生产 marketplace 要到各自的页面 Publish。会跳过检查有错误、Airtable 被人改过、源有冲突的 prompt。删除共享块 = 在每个 prompt 里把引用展开成文字，内容不丢。</div>`;
}
function libDetailHTML(m) {
  const b = blockById(m.sel);
  if (!b) return '<div class="empty-s">从左边选一个共享块。</div>';
  return `<div class="lib-dh"><label class="fld"><span>名字（改名会同步到所有用到它的格子）</span><input class="inp mono" data-ch="lib-name" value="${esc(b.name)}" spellcheck="false"></label>
      <div class="mut sm">${esc(scopeLabel(b))} · ${esc(blockWhere(b))} · 对应格子「# ${esc(b.title || '无标题')}」</div></div>
    <div class="pb-h">${ic('pencil')}共享内容 <small class="mut">在这里改，所有用到它的 prompt 一起变</small></div>
    <div class="ed blk"><pre class="bd" aria-hidden="true">${hlBlock(b.text, b.pos)}</pre><textarea data-in="lib-text" spellcheck="false" rows="6">\n${esc(b.text)}</textarea></div>
    <div class="mut sm">里面可以写 ⟦limit:…⟧ / ⟦fields:…⟧ 变量：每个 prompt 会用自己的 Schema 和长度展开它。</div>
    <div id="lib-aux">${libAuxHTML(m)}</div>`;
}
function libGroupsHTML(m) {
  const groups = S.groups.map(g => {
    const blocks = S.blocks.filter(b => b.kind === 'group' && b.key === g.id);
    const members = g.members.map(id => byId(id)).filter(Boolean);
    const addables = S.tpls.filter(t => !g.members.includes(t.id));
    return `<div class="grp"><div class="grp-h"><b>${esc(g.name)}</b><code>${esc(g.slug)}</code><span class="mut sm">${members.length} 个 prompt · ${blocks.length} 个共享块</span></div>
      <div class="chiprow">${members.map(t => `<span class="wl"><i class="dot ok"></i>${esc(t.name)}<button class="x" data-act="grp-rm" data-gid="${g.id}" data-tid="${t.id}" aria-label="移出 ${esc(t.name)}">${ic('x')}</button></span>`).join('') || '<span class="mut">还没有成员</span>'}</div>
      <div class="grp-a"><select class="sel xs" data-ch="grp-add" data-gid="${g.id}"><option value="">加一个 prompt 进来…</option>${addables.map(t => `<option value="${t.id}">${esc(t.name)}${isProd(t.marketplace) ? '' : '（测试）'}</option>`).join('')}</select>
        <button class="btn xs" data-act="grp-apply" data-gid="${g.id}" ${blocks.length && members.length ? '' : 'disabled'} title="把这个分组的每个共享块放进每个成员里（只动「文字一致」和「没有这一格」的，不覆盖你写过的不同文字）">${ic('link')}把共享块应用到全部成员</button>
        <button class="btn xs danger" data-act="grp-del" data-gid="${g.id}" ${blocks.length ? 'disabled title="分组里还有共享块，先删掉它们"' : ''}>${ic('trash')}删除分组</button></div></div>`;
  }).join('');
  return `<div class="mnote">分组 = 你自己挑的一组 prompt（不一定同一个 marketplace）。<b>分组共享块</b>在这组 prompt 里共用。比如 Optimization preferences 里的「ATTRIBUTE → BENEFIT REFERENCE」，所有生产 prompt 用同一份。</div>
    ${groups || '<div class="empty-s">还没有分组。</div>'}
    <div class="grp new"><div class="grp-h"><b>新建分组</b></div><div class="grp-a"><input class="inp" data-in="grp-name" placeholder="分组名，例如 全部生产 prompt" value="${esc(m.gname)}"><input class="inp mono" data-in="grp-slug" placeholder="代号 all_prod" value="${esc(m.gslug)}"><button class="btn primary" id="grp-new-go" data-act="grp-new" ${m.gname.trim() ? '' : 'disabled'}>${ic('plus')}新建</button></div>
    <div class="mut sm">代号只会出现在共享块的名字里（@call1·optimization_preferences·…·<b>代号</b>），只能用小写字母、数字、下划线。</div></div>`;
}
function libSuggestHTML() {
  const list = shareSuggestions();
  if (!list.length) return '<div class="empty-s">没有发现「一字不差、却各存一份」的格子。</div>';
  return `<div class="mnote">这些格子在多个 prompt 里<b>一字不差</b>，却各存了一份。做成共享块后，以后改一处就够了。</div>` + list.map((s, i) => `<div class="sug">
      <div class="sug-h"><b># ${esc(s.title)}</b><span class="badge">${esc(whereLabel(s.stage, s.pos))}</span><span class="badge ${s.kind === 'mp' ? '' : 'blk'}">${s.kind === 'mp' ? '同一个 marketplace' : '跨 marketplace → 用分组'}</span><span class="sp"></span>
        <button class="btn xs primary" data-act="sugg-share" data-i="${i}">${ic('link')}建立共享块…</button></div>
      <div class="mut sm">${s.users.length} 个 prompt：${s.users.map(u => esc(u.T.name)).join('、')} · ${fmt(s.text.length)} 字符</div>
      <div class="ci-p">${esc(s.text.replace(/\s+/g, ' ').slice(0, 180))}</div></div>`).join('');
}

/* ---------- Call 1 -> Call 2 reference picker ---------- */
function c2CellOptions(T, sel) {
  return `<option value=""${!sel ? ' selected' : ''}>自动选对应的格子</option>${T.c2.system.map(c => `<option value="${c.id}"${sel === c.id ? ' selected' : ''}>${esc('# ' + (c.title || '无标题'))}</option>`).join('')}`;
}
function crossRows(T, m) {
  const ci = crossInfo(T);
  if (!ci) return [];
  return ci.rows.filter(r => (m.path ? r.node.path === m.path : r.state === 'unused' || r.state === 'word'));
}

/* ---------- storage (Supabase) + deleting a prompt ---------- */
const SB_STATE = {
  clean: ['ok', '已保存'], dirty: ['warn', '我改过 · 还没保存'], new: ['warn', '还没存过'],
  behind: ['info', '别人保存了新版本'], conflict: ['bad', '冲突：我和别人都改过'], gone: ['bad', '别人把它删掉了'],
};

function sbChipState(T) {
  const scan = sbScan();
  const n = s => scan.filter(d => d.state === s).length;
  const mine = T ? scan.find(d => d.key === 'prompt:' + T.id) : null;
  if (S.sb.saving) return { k: 'run', text: '保存中…', title: '正在把源写进 Supabase' };
  if (S.sb.err) return { k: 'bad', text: '保存失败 · 点这里看', title: S.sb.err };
  if (n('conflict') + n('gone')) return { k: 'bad', text: '源有冲突 · ' + (n('conflict') + n('gone')), title: '有文档在别处也被改过：点开选「拉取」还是「以我的为准」' };
  if (n('behind')) return { k: 'info', text: 'Supabase 有新版本 · ' + n('behind'), title: '别人保存了新版本，点开拉取' };
  const p = n('dirty') + n('new');
  if (p) return { k: 'dirty', text: '未保存 · ' + p + (S.sb.auto ? '（自动保存中）' : ''), title: S.sb.auto ? '停下来约 1 秒后自动保存到 Supabase' : '自动保存关着：点开手动保存' };
  return { k: 'ok', text: '源已存 Supabase' + (mine ? ' · rev ' + mine.rev : ''), title: '带变量的源存在 Supabase。点开看详情。' };
}
function sbChipHTML(T) {
  const s = sbChipState(T);
  const dot = { ok: 'ok', dirty: 'dirty', run: 'dirty', bad: 'drift', info: 'new' }[s.k];
  return `<button class="sbchip ${s.k}" data-act="sb-open" title="${esc(s.title)}">${ic('db')}<i class="dot ${dot}"></i>${esc(s.text)}</button>`;
}

function storeRowHTML(d) {
  const st = SB_STATE[d.state];
  const rem = d.remote;
  let act = '';
  if (d.state === 'dirty' || d.state === 'new') act = `<button class="btn xs" data-act="sb-save">保存</button>`;
  else if (d.state === 'behind') act = `<button class="btn xs primary" data-act="sb-pull" data-key="${esc(d.key)}">拉取</button>`;
  else if (d.state === 'conflict') act = `<button class="btn xs" data-act="sb-pull" data-key="${esc(d.key)}" title="放弃我这边没保存的改动，用别人的">拉取（放弃我的）</button><button class="btn xs" data-act="sb-over" data-key="${esc(d.key)}" title="我的覆盖在别人的上面">以我的为准</button>`;
  else if (d.state === 'gone') act = `<button class="btn xs" data-act="sb-over" data-key="${esc(d.key)}" title="重新创建这份文档">重新保存</button><button class="btn xs" data-act="sb-drop" data-key="${esc(d.key)}" title="我这边也不要了（不会动 Airtable）">丢弃我这份</button>`;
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
const activeText = active => (active || []).map(a => a.prompt_code + ' v' + a.version).join('、');

const MODALS = {
  scope(m) {
    return {
      title: 'Scope · 这个 prompt 适用于哪些类目', plain: 'Scope', wide: true,
      body: `<div class="mnote">选 All = 所有类目的兜底；也可以只选具体的 Category / Item Type（具体的优先于 All）。</div>
        <div class="searchbox">${ic('search')}<input class="inp" data-in="scope-q" data-autofocus placeholder="搜索类目…" value="${esc(m.q)}"></div>
        <div class="sel-sum" id="scope-sum">${scopeSumHTML(m)}</div><div class="slist" id="scope-list">${scopeListHTML(m)}</div>`,
      foot: '<button class="btn" data-act="modal-close">取消</button><button class="btn primary" data-act="scope-apply">应用</button>',
    };
  },

  wl(m) {
    const name = m.kind === 'facts' ? 'Fact for AI' : 'Attributes for AI';
    return {
      title: '选择 ' + name, plain: name,
      body: `<div class="mnote">这是真实的字段清单（来自 Airtable 的 ${m.kind === 'facts' ? 'Fact Fields' : 'Attribute Fields'} 表），不用手打字段名。</div>
        <div class="searchbox">${ic('search')}<input class="inp" data-in="wl-q" data-autofocus placeholder="搜索字段名…" value="${esc(m.q)}"></div>
        <div class="slist" id="wl-list">${wlListHTML(m)}</div>`,
      foot: `<button class="btn" data-act="modal-close">取消</button><button class="btn primary" data-act="wl-apply">应用（<span id="wl-n">${m.sel.length}</span>）</button>`,
    };
  },

  copycell(m) {
    const T = byId(m.tid);
    const target = m.replaceId ? (T[m.stage][m.pos] || []).find(c => c.id === m.replaceId) : null;
    const n = copySelected(m).length;
    return {
      title: target ? `用其它模板的版本替换「# ${esc(target.title || '无标题')}」` : '从其它模板复制格子', plain: '复制格子', wide: true,
      body: `<div class="mnote">${target ? '选一个模板里的同名（或相近）的格子，用它的内容替换这一格。' : `勾选要复制的格子，加到「<b>${esc(T.name)}</b> · ${whereLabel(m.stage, m.pos)}」。可以多选，也可以按模板整批勾。`}
          格子里的变量会按来源模板展开成当前的值，所以复制过来的是完整的文字。</div>
        <div class="copytop"><div class="searchbox">${ic('search')}<input class="inp" data-in="copy-q" data-autofocus placeholder="搜索标题或内容…" value="${esc(m.q)}"></div>
          <label class="chk"><input type="checkbox" data-ch="copy-scope" ${m.all ? 'checked' : ''}>也显示其它位置的格子</label></div>
        <div class="copylist" id="copy-list">${copyListHTML(m)}</div>`,
      foot: `<div class="copyfoot" id="copy-foot">${copyFootHTML(m)}</div><span class="sp"></span><button class="btn" data-act="modal-close">取消</button><button class="btn primary" id="copy-go" data-act="copy-go" ${n ? '' : 'disabled'}>${target ? '替换' : '复制'}${n ? '（' + n + '）' : ''}</button>`,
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
      title: 'Fork 成测试', plain: 'Fork',
      body: `<div class="mnote">从「<b>${esc(T.name)}</b>」${isProd(T.marketplace) ? '（生产）' : ''}复制出一份测试。生产这一行完全不动；测试做好之后，用「合回生产」把有用的几格改动搬回去。</div>
        <label class="fld"><span>测试 marketplace 名</span><div class="mpname"><span class="pre">${esc(T.base)}-</span><input class="inp" data-in="fork-suffix" data-autofocus value="${esc(m.suffix)}" placeholder="例如 test0930 或你的名字"></div></label>
        <div class="fmsg ${prob ? 'bad' : 'ok'}" id="fork-msg">${prob ? esc(prob) : '将使用「' + esc(mp) + '」'}</div>
        ${nBlk.size ? `<div class="pblock"><div class="pb-h">${ic('link')}共享块（${nBlk.size} 个）</div><div class="mut sm">${Array.from(nBlk).map(esc).join('、')}</div>
          <label class="chk"><input type="checkbox" data-ch="fork-keep" ${m.keepShared ? 'checked' : ''}>测试副本继续共享这些块</label>
          <div class="mut sm">${m.keepShared ? '继续共享：在测试里改共享块，生产和别的 prompt 也会一起变 —— 做不了「只在测试里试」。' : '默认：测试副本里它们变成各自的本地文字。改测试不会影响生产；做好后用「合回生产」搬回去，那时才会改到共享块。'}</div></div>` : ''}
        <div class="willdo"><div class="wd"><span class="ok">${ic('check')}</span><div>复制 ${n} 个格子和全部设置（白名单、Schema、长度变量、模型）</div></div>
          <div class="wd"><span class="add">${ic('plus')}</span><div>Airtable：在 Prompt Manager、Generation Items、Batches 三张表里新增 Marketplace 选项「<span id="fork-mp">${esc(mp)}</span>」</div></div>
          <div class="wd"><span class="add">${ic('plus')}</span><div>Supabase：登记这个 marketplace（Publish 时自动完成）</div></div>
          <div class="wd"><span class="ok">${ic('check')}</span><div>测试时：在 Listing Generator 里选「Other…」，输入这个名字就能用测试 prompt 生成</div></div></div>`,
      foot: `<button class="btn" data-act="modal-close">取消</button><button class="btn primary" id="fork-go" data-act="fork-go" ${prob ? 'disabled' : ''}>创建测试模板</button>`,
    };
  },

  promote(m) {
    const T = byId(m.tid), base = byId(m.base);
    if (m.phase === 'done') {
      return {
        title: '已合回生产模板', plain: '合回生产',
        body: `<div class="done-box">${ic('check')}<div><b>已把 ${m.applied} 项改动应用到「${esc(base.name)}」。</b><div class="mut">这只改了工具里的生产模板，Airtable 里的生产那一行还没动。要让它生效，到生产模板里「推到 Airtable」并 Publish。</div></div></div>`,
        foot: `<button class="btn" data-act="modal-close">留在这里</button><button class="btn primary" data-act="promote-goto">去看生产模板</button>`,
      };
    }
    const nOn = m.items.filter(i => i.on).length;
    const OP = { modified: ['改动', 'warn'], added: ['新增', 'ok'], removed: ['删除', 'bad'] };
    return {
      title: `合回生产：「${esc(T.name)}」→「${esc(base.name)}」`, plain: '合回生产', wide: true,
      body: m.items.length ? `<div class="mnote">勾选要搬回生产模板的改动。没勾的保持生产原样。Airtable 的生产行此时不会被改动。</div>
        <div class="plist">${m.items.map(it => {
          const ops = diffLines(it.kind === 'setting' && /Schema|Validation/.test(it.label || '') ? it.a : normField(it.label || 'x', it.a), it.kind === 'setting' && /Schema|Validation/.test(it.label || '') ? it.b : normField(it.label || 'x', it.b));
          return `<div class="pitem${it.on ? ' on' : ''}"><label class="ph"><input type="checkbox" data-ch="promote-pick" data-i="${it.id}" ${it.on ? 'checked' : ''}>
            <span class="badge ${OP[it.op][1]}">${OP[it.op][0]}</span><span class="pw">${esc(it.where)}</span><b>${it.kind === 'cell' ? '# ' : ''}${esc(it.title)}</b>${it.shared ? `<span class="badge blk" title="${esc(it.shared)}">共享块 · 合回会同时改 ${usedTemplates(blockUsers(blockByName(it.shared))).length} 个 prompt</span>` : ''}</label>
            <details ${m.items.length <= 3 ? 'open' : ''}><summary>查看差异</summary><div class="diff">${diffRender(ops)}</div></details></div>`;
        }).join('')}</div>` : '<div class="empty-s">测试和生产模板完全一致，没有可以合回的改动。</div>',
      foot: `<button class="btn" data-act="modal-close">取消</button><button class="btn primary" data-act="promote-apply" ${nOn ? '' : 'disabled'}>应用到生产模板（${nOn}）</button>`,
    };
  },

  push(m) {
    const T = byId(m.tid);
    if (!T) return { title: '推到 Airtable', plain: '推到 Airtable', body: '<div class="empty-s">这个 prompt 已经不在了。</div>', foot: '<button class="btn primary" data-act="modal-close">关闭</button>' };
    if (m.phase === 'checking') {
      return {
        title: '推到 Airtable', plain: '推到 Airtable',
        body: `<div class="done-box">${ic('loader', 'spin')}<div><b>正在读取 Airtable 上这一行的现状…</b><div class="mut">推送前先看一眼它有没有被别人改过。</div></div></div>`, foot: '',
      };
    }
    if (m.phase === 'running') return { title: '正在推送…', plain: '推送', body: pushStepsHTML(m), foot: '' };
    if (m.phase === 'error') {
      const hint = errorHint(m.error);
      return {
        title: '推送没有完成', plain: '推送没有完成',
        body: `<div class="errline">${ic('err')}<div>${esc(m.error.message)}</div></div>${hint ? `<div class="mnote">${esc(hint)}</div>` : ''}${m.error.detail ? `<pre class="liveinfo">${esc(m.error.detail)}</pre>` : ''}${pushStepsHTML(m)}`,
        foot: `<button class="btn" data-act="modal-close">关闭</button><span class="sp"></span><button class="btn primary" data-act="push-retry">回到确认页</button>`,
      };
    }
    if (m.phase === 'done') {
      const r = m.result || {};
      return {
        title: '推送完成', plain: '推送完成',
        body: `<div class="done-box">${ic('check')}<div><b>「${esc(T.name)}」已${m.publish ? (T.retired ? '推送并停用' : '推送并 Publish') : '推送到 Airtable'}。</b>
            <div class="mut">Prompt Code #${esc(T.code)}${r.verify ? ' · ' + esc(r.verify) : ''}</div></div></div>
          ${pushStepsHTML(m)}
          ${(r.warnings || []).map(w => `<div class="errline warn">${ic('warn')}${esc(w)}</div>`).join('')}
          ${(r.missing || []).length ? `<div class="mnote">${esc(r.missing.map(x => x.table).join('、'))} 里还没有 Marketplace 选项「${esc(T.marketplace)}」：用这个名字开 batch 之前，要先在那里加上（在 Airtable 里任意一格输入新值并选 Create）。</div>` : ''}
          ${m.publish && T.liveSummary ? `<div class="pv-label">Airtable 里读回的 Live Info（开头）</div><pre class="liveinfo">${esc(T.liveSummary)}</pre>` : ''}`,
        foot: '<button class="btn primary" data-act="modal-close">关闭</button>',
      };
    }
    const p = pushState(T, m);
    const can = S.caps.createOptions;
    const rows = ['pm', 'gi', 'bt'].map(k => {
      const has = S.opts[k].has(T.marketplace);
      const note = has ? '<span class="okt">✓ 已有选项</span>'
        : !can ? '<span class="badt">✗ 还没有，要先在 Airtable 里手动加</span>'
        : k === 'pm' ? `<span class="addt">＋ 写这一行时自动创建「${esc(T.marketplace)}」</span>`
        : m.giBt ? '<span class="addt">＋ 将创建（临时新建并删掉一条空记录）</span>' : '<span class="mut">— 不创建</span>';
      return `<div class="orow2"><span>${TABLE_NAME[k]}</span>${note}</div>`;
    }).join('');
    const errs = p.r.items.filter(i => i.sev === 'error');
    const nWarn = p.r.warn;
    const body = `
      ${p.newRow && T.orphan ? `<div class="pblock warnb"><div class="pb-h">${ic('warn')}Airtable 里已经没有这一行</div><div class="mut sm">推送会新建一行，Prompt Code 会换成新的。</div></div>` : ''}
      <div class="pblock"><div class="pb-h">${ic('upload')}写入什么</div>
        <div>${p.newRow ? '在 Airtable Prompt Manager <b>新建一行</b>（Prompt Code 由 Airtable 自动分配）' : `更新 Airtable Prompt Manager 的 <b>#${T.code}</b> 行 — <b>${p.keys.length}</b> 个字段有改动`}</div>
        <div class="chiprow tight">${p.keys.length ? p.keys.map(k => `<span class="badge">${esc(k)}</span>`).join('') : '<span class="mut">没有字段变化 —— 仍可以重新推送 / Publish。</span>'}</div>
        <div class="mut sm">工具里的变量会先展开成最终文字再写进 Airtable，Airtable 里看到的是普通文本。Live Status / Live Info 这些由 sync-prompts 写的字段不会被碰。</div></div>
      <div class="pblock"><div class="pb-h">${ic('list')}Marketplace 选项（Airtable 的 3 张表）</div>${rows}
        ${p.miss.length && !can ? `<div class="mut sm">Airtable 的 API 不能给下拉字段加选项，现在的 token 也没有「创建选项」的权限。到 Airtable 里手动加一次（任意一格输入新值，选 Create）。${p.miss.includes('pm') ? '<b>Prompt Manager 里缺选项时不能推送。</b>' : 'Generation Items / Batches 里缺的只影响之后用这个名字开 batch。'}</div>` : ''}
        ${p.miss.some(k => k !== 'pm') && can ? `<label class="chk"><input type="checkbox" data-ch="push-gibt" ${m.giBt ? 'checked' : ''}>也在 Generation Items / Batches 里创建（那里的选项只能靠写一条记录来建：会临时新建再立刻删掉）</label>` : ''}</div>
      <div class="pblock"><div class="pb-h">${ic('check')}检查</div>
        ${errs.length ? errs.map(e => `<div class="lint error compact"><span class="lint-i">${ic('err')}</span><div class="lint-b"><div class="lint-t">${esc(e.title)}</div></div></div>`).join('') + '<div class="badt">有错误，先修好再推送。</div>' : `<div><span class="okt">0 个错误</span>${nWarn ? ` · <span class="badt2">${nWarn} 个警告（不阻止推送）</span>` : ''}</div>`}</div>
      <div class="pblock${p.sbBad.length ? ' warnb' : ''}"><div class="pb-h">${ic('db')}源（Supabase）</div>
        ${p.sbBad.length ? `<div class="errline">${ic('err')}这些文档在 Supabase 上有别人保存的新版本：${p.sbBad.map(d => esc(d.label)).join('、')}。先解决再推送，否则会用旧的源盖掉别人的改动。</div><button class="btn xs" data-act="sb-open">去解决</button>`
          : p.sbPend.length ? `<div>推送前会先把 <b>${p.sbPend.length}</b> 项保存到 Supabase：<span class="mut">${p.sbPend.slice(0, 4).map(d => esc(d.label)).join('、')}${p.sbPend.length > 4 ? ' 等' : ''}</span></div>` : '<span class="okt">✓ 源已保存在 Supabase</span>'}</div>
      ${p.drift ? `<div class="pblock warnb"><div class="pb-h">${ic('warn')}Airtable 上的内容在你上次同步之后被人改过</div>
        <div class="mut sm">继续推送会覆盖它们。建议先看「对比」，或先拉回他们的改动。</div>
        <label class="chk"><input type="checkbox" data-ch="push-ack" ${m.ack ? 'checked' : ''}>我知道会覆盖 Airtable 里的这些改动</label>
        <div><button class="btn xs" data-act="push-pull">先拉回 Airtable 的改动</button></div></div>` : ''}
      <div class="pblock"><div class="pb-h">${ic('zap')}Publish</div>
        <label class="chk"><input type="checkbox" data-ch="push-publish" ${m.publish ? 'checked' : ''}>推送后立即 Publish（调用 sync-prompts，读回 Live Info 核对）</label>
        <div class="mut sm">${p.prod ? '生产 marketplace：默认只写 Airtable，不 Publish；Publish 要二次确认。' : '测试 marketplace：默认一步到位。'} sync-prompts 会发布这个 marketplace 里所有勾着 Publish 的行 —— 如果别的行也勾着，会先拦住。</div>
        ${p.prod && m.publish ? `<div class="confirm"><span>输入 <code>${esc(T.marketplace)}</code> 确认：</span><input class="inp" data-in="push-confirm" value="${esc(m.confirm)}" placeholder="${esc(T.marketplace)}" autocomplete="off"></div>` : ''}</div>`;
    return {
      title: `推到 Airtable：${esc(T.name)}`, plain: '推到 Airtable', wide: true, body,
      foot: `<span class="sp"></span><button class="btn" data-act="modal-close">取消</button><button class="btn primary" id="push-go" data-act="push-go" ${canPush(m) ? '' : 'disabled'}>${m.publish ? (T.retired ? '推送并停用' : '推送并 Publish') : '推送'}</button>`,
    };
  },

  fields(m) {
    const T = byId(m.tid);
    if (!T) return { title: '字段管理', plain: '字段管理', body: '<div class="empty-s">这个 prompt 已经不在了。</div>', foot: '<button class="btn primary" data-act="modal-close">关闭</button>' };
    const st = T.calls === 2 ? m.stage : 'c1';
    const nodes = nodesOf(T, st);
    const sb = schemaBlock(T, st);
    const note = d => {
      const b = [];
      if (d.minLength != null || d.maxLength != null) b.push((d.minLength == null ? '' : d.minLength) + '–' + (d.maxLength == null ? '' : d.maxLength) + ' 字符');
      if (d.minItems != null || d.maxItems != null) b.push((d.minItems == null ? '' : d.minItems) + '–' + (d.maxItems == null ? '' : d.maxItems) + ' 条');
      const it = d.items;
      if (it && it.type !== 'object' && (it.minLength != null || it.maxLength != null)) b.push('每条 ' + (it.minLength == null ? '' : it.minLength) + '–' + (it.maxLength == null ? '' : it.maxLength) + ' 字符');
      return b.join(' · ');
    };
    const rows = nodes.map(n => {
      const cond = n.enum ? `<span class="chiprow tight">${enumChipsHTML(n, st)}</span>` : `<span class="mut sm">${esc(note(n.def))}</span>`;
      const at = `data-stage="${st}" data-path="${esc(n.path)}"`;
      return `<tr><td class="fm-n"><span style="padding-left:${n.depth * 16}px"><code>${esc(n.name)}</code></span></td><td class="nw sm">${esc(nodeTypeLabel(n))}</td>
        <td class="nw"><input type="checkbox" data-ch="field-req" ${at} ${n.required ? 'checked' : ''} aria-label="必填"></td><td>${cond}</td>
        <td class="nw"><button class="ib" data-act="field-rename" ${at} title="改名（Schema、校验、文字里的变量一起改）" aria-label="改名">${ic('pencil')}</button><button class="ib danger" data-act="field-del" ${at} title="删除这个字段" aria-label="删除">${ic('trash')}</button></td></tr>`;
    }).join('');
    const tabs = T.calls === 2 ? `<div class="seg"><button class="${st === 'c1' ? 'on' : ''}" data-act="fm-stage" data-s="c1">Call 1</button><button class="${st === 'c2' ? 'on' : ''}" data-act="fm-stage" data-s="c2">Call 2</button></div>` : '';
    return {
      title: `字段管理 · ${esc(T.name)}`, plain: '字段管理', wide: 'xl',
      body: `<div class="mnote">${esc(T.name)} 的 Output Schema 里的全部字段。改名、删除、必填、可选值在这里一处管；System Prompt 里的字段清单、校验、变量、Call 2 的引用都会跟着变。${sb ? `<br><b>这份 Schema 是共享块 <code>${esc(sb.name)}</code>：在这里改的是共享的那一份，用到它的 prompt 一起变。</b>` : ''}</div>
        <div class="storebar">${tabs}<span class="sp"></span><button class="btn sm primary" data-act="field-add" data-stage="${st}">${ic('plus')}添加字段</button></div>
        ${nodes.length ? `<div class="tablewrap fmt"><table class="lt"><thead><tr><th>字段</th><th>类型</th><th>必填</th><th>可选值 / 范围</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="empty-s">Output Schema 里没有字段，或者它不是合法的 JSON。</div>'}
        <div class="mut sm">长度 / 条数的数字在「字段与长度」里改；字段的类型、其它限制，在 Output Schema 的「编辑 JSON」里改。所有改动都可以 Ctrl+Z。</div>`,
      foot: '<button class="btn primary" data-act="modal-close">完成</button>',
    };
  },

  enumren(m) {
    const T = byId(m.tid), node = nodeAt(T, m.stage, m.path);
    const problem = node ? enumProblem(node, m.name, m.old) : '找不到这个字段';
    const ments = findMentions(T, m.old);
    return {
      title: `改可选值：${esc(m.old)}`, plain: '改可选值',
      body: `<div class="mnote">把 <code>${esc(m.path)}</code> 的可选值 <code>${esc(m.old)}</code> 改名。Output Schema 里的这个值会改；文字里用 <code>⟦enum:…⟧</code> 的清单会自动跟上。</div>
        <label class="fld"><span>新的值</span><input class="inp mono" data-in="enumren-name" data-autofocus value="${esc(m.name)}" spellcheck="false" autocomplete="off"></label>
        <div class="fmsg ${problem ? 'bad' : 'ok'}" id="enr-msg">${problem ? esc(problem) : '会同步修改下面勾上的'}</div>
        ${ments.length ? `<div class="pb-h">${ic('list')}文字里直接写了「${esc(m.old)}」的地方（${ments.length} 处）</div>
          <div class="ments">${ments.map(x => `<label class="ment${m.sel.includes(x.id) ? ' on' : ''}"><input type="checkbox" data-ch="enumren-ment" data-id="${esc(x.id)}" ${m.sel.includes(x.id) ? 'checked' : ''}>
            <span class="badge">${x.stage === 'c1' ? 'Call 1' : 'Call 2'}</span><span class="mut sm">${esc(POS_LABEL[x.pos])}${x.cell.title ? ' · # ' + esc(x.cell.title) : ''}</span><div class="mtx">${esc(x.snippet)}</div></label>`).join('')}</div>
          <div class="mut sm">这些是普通文字，不是变量，所以要你确认。勾上的会一起改成新的值。</div>` : ''}`,
      foot: `<button class="btn" data-act="modal-close">取消</button><button class="btn primary" id="enr-go" data-act="enumren-go" ${problem || m.name.trim() === m.old ? 'disabled' : ''}>改名</button>`,
    };
  },

  link(m) {
    const T = byId(m.tid);
    const plan = m.plan;
    const sum = linkSummary(plan);
    const stageName = T.calls === 1 ? '单次调用' : m.stage === 'c1' ? 'Call 1' : 'Call 2';
    const nLists = plan.lists.length;
    return {
      title: `联动：${stageName} 的长度 / 条数 / 清单`, plain: '联动', wide: true,
      body: `<div class="mnote">把写死的数字和清单换成<b>变量</b>。同一个值在 System Prompt 文字、Output Schema、Validation Rules 里用同一个变量，改一处，三处一起变；System Prompt 里列字段 / 枚举的清单也跟着 Schema 走。Airtable 里最终还是普通文字。</div>
        ${plan.groups.length ? `<div class="pb-h">${ic('list')}长度 / 条数（${plan.groups.length} 项可联动）</div><div class="lgs">${plan.groups.map(linkGroupHTML).join('')}</div>` : '<div class="pblock"><span class="okt">没有待联动的数字。</span></div>'}
        ${nLists ? `<div class="pb-h">${ic('list')}System Prompt 里的清单（${nLists} 个和 Schema 完全一致）</div><div class="lgs">${plan.lists.map((p, i) => `<label class="lg${p.on ? ' on' : ''}"><div class="lgh"><input type="checkbox" data-ch="link-list" data-i="${i}" ${p.on ? 'checked' : ''}>
            <span><b>${p.cell.title ? '# ' + esc(p.cell.title) : '（无标题）'}</b>：${p.blk.items.length} 项</span><span class="chip v">${esc(p.token)}</span><span class="mut sm">${p.same ? '拼出来和现在一字不差' : '写法 / 顺序会按 Schema 重排'}</span></div>
            <pre class="lpre">${esc(p.blk.text)}</pre></label>`).join('')}</div>` : ''}
        <div class="willdo"><div class="wd"><span class="add">${ic('plus')}</span><div>将把 <b>${sum.nums}</b> 处数字（${sum.groups} 项）和 <b>${sum.lists}</b> 个清单换成变量。推送出去的文字不变，除非你在上面选了「采用」另一个值。</div></div></div>`,
      foot: `<button class="btn" data-act="modal-close">取消</button><button class="btn primary" id="link-go" data-act="link-apply" ${sum.groups || sum.lists ? '' : 'disabled'}>联动所选</button>`,
    };
  },

  flatten(m) {
    const T = byId(m.tid);
    const nl = Object.keys(T.L[m.stage] || {}).length;
    const nt = stageCellsAll(T, m.stage).reduce((n, c) => n + tokensIn(c.text).length, 0) + tokensIn(schemaRaw(T, m.stage)).length + (m.stage === ownerStage(T) ? tokensIn(T.validation).length : 0);
    return {
      title: '把变量展开成文字', plain: '展开变量',
      body: `<div class="mnote">所有变量（${nt} 处，${nl} 个长度值）会替换成它们现在的值：数字变回普通数字，字段清单变回普通的 <code>- name</code> 列表。推送出去的内容不变，但以后改一处不会再带动另外两处。</div>`,
      foot: `<button class="btn" data-act="modal-close">取消</button><button class="btn primary" data-act="flatten-go">展开</button>`,
    };
  },

  rename(m) {
    const T = byId(m.tid);
    const pv = renamePreview(T, m.stage, m.path, m.name.trim());
    const node = pv.node;
    const rows = [];
    rows.push(`<div class="wd"><span class="ok">${ic('check')}</span><div>Output Schema：字段名${node.required ? ' 和 required' : ''}</div></div>`);
    if (pv.validation) rows.push(`<div class="wd"><span class="ok">${ic('check')}</span><div>Validation Rules：键名</div></div>`);
    if (pv.limitKeys.length || pv.tokens) rows.push(`<div class="wd"><span class="ok">${ic('check')}</span><div>变量：${pv.tokens} 处引用、${pv.limitKeys.length} 个长度值跟着改名</div></div>`);
    if (pv.boundCells.length || pv.bindings) rows.push(`<div class="wd"><span class="ok">${ic('check')}</span><div>格子对应关系：${pv.boundCells.map(c => '「# ' + esc(c.title) + '」').join('、') || pv.bindings + ' 处'}</div></div>`);
    const ment = pv.mentions.length ? `<div class="pb-h">${ic('list')}文字里直接写了「${esc(node.name)}」的地方（${pv.mentions.length} 处）</div>
      <div class="ments">${pv.mentions.map(x => `<label class="ment${m.sel.includes(x.id) ? ' on' : ''}"><input type="checkbox" data-ch="rename-ment" data-id="${esc(x.id)}" ${m.sel.includes(x.id) ? 'checked' : ''}>
        <span class="badge">${x.stage === 'c1' ? 'Call 1' : 'Call 2'}</span><span class="mut sm">${esc(POS_LABEL[x.pos])}${x.cell.title ? ' · # ' + esc(x.cell.title) : ''}</span><div class="mtx">${esc(x.snippet)}</div></label>`).join('')}</div>
      <div class="mut sm">这些是普通文字，不是变量，所以要你确认。勾上的会一起改成新名字。</div>` : '';
    return {
      title: `改名：${esc(m.path)}`, plain: '改名', wide: true,
      body: `<div class="mnote">一次改掉所有相关的地方，避免 Schema 改了、文字没跟着改。</div>
        <label class="fld"><span>新名字</span><div class="mpname">${node.parent ? `<span class="pre">${esc(node.parent)}.</span>` : ''}<input class="inp mono" data-in="rename-name" data-autofocus value="${esc(m.name)}" spellcheck="false"></div></label>
        <div class="fmsg ${pv.problem ? 'bad' : 'ok'}" id="rn-msg">${pv.problem ? esc(pv.problem) : '会同步修改下面这些'}</div>
        <div class="willdo">${rows.join('')}</div>${ment}
        ${pv.mapping ? `<div class="pblock warnb"><div class="pb-h">${ic('warn')}这是最终输出字段</div><div class="mut sm">Excel 模板的映射规则（mapping_rules 里的 <code>$.${esc(node.name)}</code>）引用的就是这个字段名。改名之后，要同步改映射，否则那一格会取不到值。</div></div>` : ''}`,
      foot: `<button class="btn" data-act="modal-close">取消</button><button class="btn primary" id="rn-go" data-act="rename-go" ${pv.problem || m.name.trim() === node.name ? 'disabled' : ''}>改名</button>`,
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
    const kinds = [['text', '文本'], ['list', '文本列表']].concat(child ? [] : [['object', '对象（含子字段）']]);
    const rows = [];
    rows.push(`<div class="wd"><span class="ok">${ic('check')}</span><div>Output Schema（${m.stage === 'c1' ? (T.calls === 2 ? 'Call 1' : '单次调用') : 'Call 2'}）：${child ? '在 <code>' + esc(container.path) + '</code> 下' : '新增顶层字段'}${m.required ? '，必填' : ''}</div></div>`);
    if (!child && owner) rows.push(`<div class="wd"><span class="${m.validation ? 'ok' : 'add'}">${ic(m.validation ? 'check' : 'plus')}</span><div>${m.validation ? 'Validation Rules：写进校验键（只写校验代码读得到的键）' : 'Validation Rules：不写'}</div></div>`);
    else if (child) rows.push(`<div class="wd"><span class="mut">${ic('info')}</span><div class="mut">子字段不进 Validation Rules（校验代码只看顶层字段）</div></div>`);
    rows.push(`<div class="wd"><span class="ok">${ic('check')}</span><div>System Prompt：${cell ? (child ? '这一格里手写的字段清单会加一行；用变量生成的清单自动更新' : '把说明写进「# ' + esc(cell.title || '无标题') + '」这一格的末尾，长度用变量') : m.scaffold ? '新建一格讲它，长度用变量' : '不新建格子'}</div></div>`);
    return {
      title: cell ? `在「# ${esc(cell.title || '无标题')}」里新增字段` : '添加输出字段', plain: '添加字段', wide: true,
      body: `<div class="mnote">字段在 System Prompt 里诞生：写下它，Output Schema${!child && owner ? '、Validation Rules' : ''}${c1two ? '、Call 2' : ''} 自动跟上，长度用同一个变量连起来。</div>
        ${container ? `<div class="fld"><span>加在哪里</span><div class="seg"><button class="${!child ? 'on' : ''}" data-act="af-where" data-v="top">新的顶层字段</button><button class="${child ? 'on' : ''}" data-act="af-where" data-v="child">「${esc(container.path)}」的子字段</button></div></div>` : ''}
        <div class="grid2">
          <label class="fld"><span>字段名</span><input class="inp mono" data-in="af-name" data-autofocus value="${esc(m.name)}" placeholder="例如 item_highlight" spellcheck="false"></label>
          <div class="fld"><span>类型</span><div class="seg">${kinds.map(([v, l]) => `<button class="${m.kind === v ? 'on' : ''}" data-act="af-kind" data-v="${v}">${l}</button>`).join('')}</div></div>
          ${m.kind === 'text' ? `<div class="fld span2"><span>字符数（可留空）</span><div class="rng">${num('cmin', '最小')}<span class="mut">–</span>${num('cmax', '最大')}</div></div>`
            : m.kind === 'list' ? `<div class="fld"><span>条数（可留空）</span><div class="rng">${num('imin', '最少')}<span class="mut">–</span>${num('imax', '最多')}</div></div>
               <div class="fld"><span>每条字符数（可留空）</span><div class="rng">${num('icmin', '最小')}<span class="mut">–</span>${num('icmax', '最大')}</div></div>`
            : `<label class="fld span2"><span>子字段名（空格 / 逗号 / 换行分隔）</span><textarea class="plain-ta mono" data-in="af-children" rows="3" placeholder="fact&#10;shopper_value">${esc(m.children)}</textarea></label>`}
        </div>
        <div class="checks"><label class="chk"><input type="checkbox" data-ch="af-flag" data-k="required" ${m.required ? 'checked' : ''}>必填（写进 Schema 的 required）</label>
          ${!child && owner && m.kind !== 'object' ? `<label class="chk"><input type="checkbox" data-ch="af-flag" data-k="validation" ${m.validation ? 'checked' : ''}>同时写进 Validation Rules</label>` : ''}
          ${!cell && !child ? `<label class="chk"><input type="checkbox" data-ch="af-flag" data-k="scaffold" ${m.scaffold ? 'checked' : ''}>在 System Prompt 里新建一格，讲这个字段怎么写</label>` : ''}</div>
        ${c1two ? `<div class="xref"><label class="chk"><input type="checkbox" data-ch="af-flag" data-k="cross" ${m.cross ? 'checked' : ''}>让 Call 2 的 System Prompt 也引用它（Call 1 输出了它，Call 2 才知道要用）</label>
          ${m.cross ? `<label class="fbind">写进 Call 2 的 <select class="sel xs" data-ch="af-crosscell">${c2CellOptions(T, m.crossCell)}</select></label>` : ''}</div>` : ''}
        <div class="fmsg ${problem ? 'bad' : 'ok'}" id="af-msg">${problem ? esc(problem) : '这样一次加完：'}</div>
        <div class="willdo">${rows.join('')}${c1two && m.cross ? `<div class="wd"><span class="ok">${ic('check')}</span><div>Call 2 · System Prompt：加一句「Use the approved ⟦in:字段⟧ from the content plan.」，是引用，Call 1 改名它跟着改</div></div>` : ''}</div>`,
      foot: `<button class="btn" data-act="modal-close">取消</button><button class="btn primary" id="af-go" data-act="af-go" ${problem ? 'disabled' : ''}>添加</button>`,
    };
  },

  share(m) {
    const T = byId(m.tid), cell = cellIn(T, m.stage, m.pos, m.cellId);
    const prob = shareProblem(m);
    const n = Object.values(m.pick).filter(Boolean).length + 1;
    const g = m.groupId ? groupById(m.groupId) : null;
    return {
      title: `设为共享块：「# ${esc(cell.title || '无标题')}」`, plain: '设为共享块', wide: true,
      body: `<div class="mnote">把这一格的文字放进<b>共享库</b>。下面选中的 prompt 里的同名格子，都会换成对它的<b>引用</b>（<code>⟦@…⟧</code>）：以后只改一处，所有用到它的 prompt 一起变。Airtable 里存的仍是展开后的普通文字。</div>
        <div class="pb-h">${ic('link')}① 共享范围</div>
        <div class="seg"><button class="${m.kind === 'mp' ? 'on' : ''}" data-act="share-kind" data-v="mp">整个 marketplace「${esc(dispName(T.base))}」</button><button class="${m.kind === 'group' ? 'on' : ''}" data-act="share-kind" data-v="group">一个分组（自己挑）</button></div>
        <div class="mut sm">${m.kind === 'mp' ? '这个 marketplace 下的 prompt（生产、测试、各 Scope 的行）都可以用它。通常用于 System Prompt 里讲这个 marketplace 自己规则的格子。' : '分组 = 你自己挑的一组 prompt，可以跨 marketplace。通常用于所有 marketplace 都一样的内容，比如 Optimization preferences。'}</div>
        ${m.kind === 'group' ? `<div class="grid2"><label class="fld"><span>分组</span><select class="sel" data-ch="share-group">${S.groups.map(x => `<option value="${x.id}"${m.groupId === x.id ? ' selected' : ''}>${esc(x.name)}（${x.members.length} 个 prompt）</option>`).join('')}<option value="">新建分组…</option></select></label>
          ${!m.groupId ? `<div></div><label class="fld"><span>新分组的名字</span><input class="inp" data-in="share-gname" value="${esc(m.groupName)}" placeholder="例如 全部生产 prompt"></label>
            <label class="fld"><span>代号（英文，用在名字里）</span><input class="inp mono" data-in="share-gslug" value="${esc(m.groupSlug)}" placeholder="${esc(groupSlugOf(m.groupName) === 'group' ? 'all_prod' : groupSlugOf(m.groupName))}" spellcheck="false"></label>` : ''}</div>` : ''}
        <div class="pb-h">${ic('pencil')}② 名字</div>
        <label class="fld"><input class="inp mono" data-in="share-name" value="${esc(m.name)}" spellcheck="false"><span class="mut sm">格式：@调用·位置·格子·范围 ——「${esc(BL_STAGE[m.stage])} · ${esc(BL_POS[m.pos])} · ${esc(slugOf(cell.title) || 'cell')} · ${esc(shareScopeSlug(m))}」。自动生成，可以改。</span></label>
        <div class="pb-h">${ic('list')}③ 哪些 prompt 一起用</div>
        <div class="membs" id="share-membs">${shareMembersHTML(m)}</div>
        <div class="fmsg ${prob ? 'bad' : 'ok'}" id="share-msg">${prob ? esc(prob) : '将创建 1 个共享块，' + n + ' 个 prompt 引用它' + (g ? '（分组「' + esc(g.name) + '」）' : '')}</div>`,
      foot: `<button class="btn" data-act="modal-close">取消</button><button class="btn primary" id="share-go" data-act="share-go" ${prob ? 'disabled' : ''}>${ic('link')}创建共享块</button>`,
    };
  },

  library(m) {
    const nSug = shareSuggestions().length;
    const tabs = [['blocks', '共享块', S.blocks.length], ['groups', '分组', S.groups.length], ['suggest', '建议', nSug]];
    const body = m.tab === 'groups' ? libGroupsHTML(m) : m.tab === 'suggest' ? libSuggestHTML()
      : `<div class="lib"><div class="lib-l" id="lib-list">${libListHTML(m)}</div><div class="lib-r" id="lib-detail">${libDetailHTML(m)}</div></div>`;
    return {
      title: '共享库 · 全局联动', plain: '共享库', wide: 'xl',
      body: `<div class="mnote">一个共享块 = 存一份的文字，被很多 prompt 引用。在这里（或任何引用它的格子里）改一次，所有用到它的 prompt 一起变。System Prompt 的格子默认<b>跟着 marketplace</b>，Optimization preferences 默认<b>跟着分组</b>，两种范围对任何格子都可用。</div>
        <div class="libtabs">${tabs.map(([k, l, n]) => `<button class="stab${m.tab === k ? ' on' : ''}" data-act="lib-tab" data-t="${k}">${l}${n ? ` <span class="pill">${n}</span>` : ''}</button>`).join('')}</div>${body}`,
      foot: '<button class="btn primary" data-act="modal-close">完成</button>',
    };
  },

  crossref(m) {
    const T = byId(m.tid);
    const rows = crossRows(T, m);
    const n = rows.filter(r => m.picks[r.node.path]).length;
    return {
      title: m.path ? `让 Call 2 引用：${esc(m.path)}` : '让 Call 2 引用 Call 1 的字段', plain: '让 Call 2 引用', wide: true,
      body: `<div class="mnote">Call 1 输出了这些字段，但 Call 2 的 System Prompt 里没有用到它们。选要加的，会在 Call 2 对应的格子末尾加一句 <code>Use the approved ⟦in:字段⟧ from the content plan.</code>（引用，Call 1 改名 / 删除时跟着变）。</div>
        ${rows.length ? `<div class="xpick">${rows.map(r => `<div class="xp${m.picks[r.node.path] ? ' on' : ''}"><label class="chk"><input type="checkbox" data-ch="xr-pick" data-path="${esc(r.node.path)}" ${m.picks[r.node.path] ? 'checked' : ''}><code>${esc(r.node.path)}</code>${crossStateHTML(r)}</label>
          <select class="sel xs" data-ch="xr-cell" data-path="${esc(r.node.path)}">${c2CellOptions(T, m.cells[r.node.path] || '')}</select></div>`).join('')}</div>` : '<div class="empty-s">Call 1 的字段 Call 2 都用到了。</div>'}`,
      foot: `<button class="btn" data-act="modal-close">取消</button><button class="btn primary" data-act="xr-go" ${n ? '' : 'disabled'}>加进 Call 2（${n}）</button>`,
    };
  },

  delfield(m) {
    const T = byId(m.tid);
    const node = nodeAt(T, m.stage, m.path);
    const A = analyzeStage(T, m.stage);
    const cells = node && !node.parent ? T[m.stage].system.filter(c => boundNode(c, A.nodes) === node) : [];
    const keys = Object.keys(T.L[m.stage] || {}).filter(k => k.startsWith(m.path + '.'));
    return {
      title: `删除字段：${esc(m.path)}`, plain: '删除字段',
      body: `<div class="mnote">会从 Output Schema${node && !node.parent && m.stage === ownerStage(T) ? ' 和 Validation Rules' : ''} 里删掉它${keys.length ? `，并删除 ${keys.length} 个相关的长度值` : ''}。System Prompt 里指向它的变量会变回普通文字。</div>
        ${cells.length ? `<label class="chk"><input type="checkbox" data-ch="df-cells" ${m.deleteCells ? 'checked' : ''}>同时删除讲它的格子：${cells.map(c => '「# ' + esc(c.title || '无标题') + '」').join('、')}</label>` : ''}`,
      foot: `<button class="btn" data-act="modal-close">取消</button><button class="btn primary danger" data-act="df-go">删除</button>`,
    };
  },

  dbl(m) {
    return {
      title: '处理 {{' + esc(m.name) + '}}', plain: '处理占位符',
      body: `<div class="mnote"><code>{{${esc(m.name)}}}</code> 现在没有任何程序会填它，模型收到的是这几个字面字符。你有两个选择：</div>
        <label class="fld"><span>用一段文字替换它（比如那份参考内容）</span><textarea class="plain-ta" data-in="dbl-text" data-autofocus rows="6" placeholder="粘贴参考内容。留空就不能替换。">${esc(m.text)}</textarea></label>
        <div class="mut sm">更好的做法（正式版）：把这份参考内容做成一个「共用格子」，所有 marketplace 的模板引用同一份；改一处，全部更新。</div>`,
      foot: `<button class="btn" data-act="modal-close">取消</button><button class="btn" data-act="dbl-off">停用含它的格子</button><button class="btn primary" id="dbl-go" data-act="dbl-replace" ${m.text.trim() ? '' : 'disabled'}>替换占位符</button>`,
    };
  },

  new(m) {
    const prob = newProblem(m);
    const isNewMp = m.mp === '__new__';
    const from = m.from ? byId(m.from) : null;
    const needRename = from && from.base !== newBase(m);
    return {
      title: '新建模板', plain: '新建模板', wide: true,
      body: `<div class="pb-h">${ic('copy')}① 从哪里开始</div>
        <div class="searchbox">${ic('search')}<input class="inp" data-in="new-from-q" placeholder="找一个现有模板…" value="${esc(m.fromQ || '')}"></div>
        <div class="scards" id="new-cards">${newCardsHTML(m)}</div>
        <div class="pb-h">${ic('list')}② 分类</div>
        <div class="grid2">
          <label class="fld"><span>Marketplace</span><select class="sel" data-ch="new-mp">${PROD.filter(p => p !== 'Website').map(p => `<option${m.mp === p ? ' selected' : ''}>${esc(p)}</option>`).join('')}<option value="__new__"${isNewMp ? ' selected' : ''}>新 marketplace…</option></select></label>
          ${isNewMp ? `<label class="fld"><span>新 marketplace 的名字</span><input class="inp" data-in="new-mpname" value="${esc(m.mpName)}" placeholder="例如 Lowe's"></label>` : '<div></div>'}
          <div class="fld"><span>环境</span><div class="seg"><button class="${m.env === 'prod' ? 'on' : ''}" data-act="new-env" data-v="prod" ${isNewMp ? 'disabled' : ''}>生产</button><button class="${m.env === 'test' || isNewMp ? 'on' : ''}" data-act="new-env" data-v="test">测试</button></div></div>
          ${m.env === 'test' || isNewMp ? `<label class="fld"><span>测试后缀</span><div class="mpname"><span class="pre">${esc(newBase(m))}-</span><input class="inp" data-in="new-suffix" value="${esc(m.suffix)}" placeholder="test0930"></div></label>` : '<div></div>'}
          <div class="fld"><span>调用</span><div class="seg"><button class="${m.calls === 1 ? 'on' : ''}" data-act="new-calls" data-n="1">1 call</button><button class="${m.calls === 2 ? 'on' : ''}" data-act="new-calls" data-n="2">2 calls</button></div></div>
          <div class="fld"><span>Scope</span><button class="btn" data-act="new-scope">${m.scopes.includes(ALL_SCOPE) ? 'All categories' : m.scopes.length + ' 个 scope'}${ic('chev')}</button></div>
          <label class="fld span2"><span>Prompt Name</span><input class="inp" data-in="new-name" value="${esc(m.name)}" placeholder="${esc(newDefaultName(m))}"></label>
        </div>
        ${needRename ? `<label class="chk"><input type="checkbox" data-ch="new-rename" ${m.rename ? 'checked' : ''}>把复制过来的文字里的「${esc(dispName(from.base))}」换成「${esc(dispName(newBase(m)))}」</label>` : ''}
        <div class="fmsg ${prob ? 'bad' : 'ok'}" id="new-msg">${prob ? esc(prob) : 'Airtable 的 Marketplace 字段会写成「' + esc(newMarketplace(m)) + '」' + (from ? '，内容复制自「' + esc(from.name) + '」' : '')}</div>
        ${isNewMp ? `<div class="mut sm">新 marketplace 先作为自定义名使用（和现在的「Other…」一样）；要成为正式 marketplace，还需要把它加进 supabase/functions/_shared/marketplaces.ts。</div>` : ''}`,
      foot: `<button class="btn" data-act="modal-close">取消</button><button class="btn primary" id="new-go" data-act="new-go" ${prob ? 'disabled' : ''}>创建</button>`,
    };
  },

  store(m) {
    const scan = sbScan();
    const pend = sbPending(scan).length;
    const kinds = ['prompt', 'block', 'group'];
    const body = `<div class="mnote">带变量的<b>「源」</b>存在 Supabase：一张表 <code>prompt_assistant_docs</code>，加一个很薄的 Edge Function。其它东西都不用 Supabase 存 —— 拼装、检查、对比在网页里现算；运行时（sync-prompts、生成链）完全不读它。</div>
      <div class="flow3">
        <div class="fb"><b>① 草稿 · Supabase</b><span>带 <code>⟦变量⟧</code> 的源：格子、共享块、分组、长度值</span><em>${S.sb.auto ? '改完约 1 秒自动保存' : '手动保存'}</em></div>
        <div class="fa">→</div>
        <div class="fb"><b>② Airtable · Prompt Manager</b><span>展开后的普通文字（没有 ⟦⟧）</span><em>点「推到 Airtable」才写</em></div>
        <div class="fa">→</div>
        <div class="fb"><b>③ 线上 · prompt_versions</b><span>sync-prompts 读 Airtable 发布</span><em>勾 Publish 才生效</em></div>
      </div>
      ${S.sb.err ? `<div class="errline">${ic('err')}<div>上次保存失败：${esc(S.sb.err)}</div><button class="btn xs" data-act="sb-save">重试</button></div>` : ''}
      <div class="storebar"><label class="chk"><input type="checkbox" data-ch="sb-auto" ${S.sb.auto ? 'checked' : ''}>自动保存草稿到 Supabase</label>
        <span class="sp"></span>${S.sb.last ? `<span class="mut sm">上次保存 ${esc(S.sb.last.at)}（${S.sb.last.n} 项）</span>` : ''}
        <button class="btn sm" data-act="sb-refresh" title="问一下 Supabase 有没有别人保存的新版本">${ic('refresh')}检查别人的改动</button>
        <button class="btn sm primary" data-act="sb-save" ${pend ? '' : 'disabled'}>${ic('upload')}保存${pend ? '（' + pend + '）' : ''}</button>
        <button class="btn sm" data-act="sb-pull-all" ${scan.some(d => d.state === 'behind') ? '' : 'disabled'}>${ic('download')}拉取别人的新版本</button></div>
      <div class="tablewrap sbt"><table class="lt"><thead><tr><th>类型</th><th>名字</th><th>rev</th><th>大小</th><th>状态</th><th>最后保存</th><th></th></tr></thead>
        <tbody>${kinds.map(k => scan.filter(d => d.kind === k).sort((x, y) => x.label.localeCompare(y.label)).map(storeRowHTML).join('')).join('')}</tbody></table></div>
      <div class="mut sm">一个 doc 同时有三份：Supabase 现在的、这个页面上次载入 / 保存的、屏幕上的。只有我改 → 「还没保存」；只有别人改 → 「新版本」；<b>两边都改了 → 冲突</b>，不会悄悄覆盖，要你选。保存一个 prompt 时它用到的共享块、分组各存各的。</div>
      <details class="sbd"><summary>Supabase 里存了什么、没存什么</summary>
        <div class="mut sm">存：每个 prompt 的源（格子、变量、长度值、Schema 原文、上次同步 Airtable 时的文字快照）、共享块、分组。表是 <code>prompt_assistant_docs(kind, key, rev, body jsonb, updated_by, updated_at)</code>，只有 Edge Function <code>prompt-assistant</code>（admin）能读写（sql/92）。<br>
        不存：拼装好的 prompt、检查结果、对比、预览（都是网页里现算）· Airtable 里的展开文字（它是 Airtable 的）· <code>prompt_versions</code> 里的发布历史（仍然只由 sync-prompts 写）。</div></details>`;
    return { title: `${ic('db')} 数据存在哪里 · Supabase`, plain: '数据存在哪里', wide: 'xl', body, foot: '<button class="btn primary" data-act="modal-close">完成</button>' };
  },

  delprompt(m) {
    if (m.phase === 'checking') {
      return { title: '删除 prompt', plain: '删除 prompt', body: `<div class="done-box">${ic('loader', 'spin')}<div><b>正在问 Supabase：它现在有没有线上版本…</b><div class="mut">删除前以 Supabase 里真正生效的版本为准，不看 Airtable 里的文字。</div></div></div>`, foot: '' };
    }
    if (m.phase === 'running' || m.phase === 'retiring') return { title: m.phase === 'retiring' ? '正在停用…' : '正在删除…', plain: '删除 prompt', body: pushStepsHTML(m), foot: '' };
    if (m.phase === 'error') {
      const hint = errorHint(m.error);
      return {
        title: '没有完成', plain: '没有完成',
        body: `<div class="errline">${ic('err')}<div>${esc(m.error.message)}</div></div>${hint ? `<div class="mnote">${esc(hint)}</div>` : ''}${m.error.detail ? `<pre class="liveinfo">${esc(m.error.detail)}</pre>` : ''}${m.steps ? pushStepsHTML(m) : ''}`,
        foot: '<button class="btn" data-act="modal-close">关闭</button><span class="sp"></span><button class="btn primary" data-act="del-back">回到上一步</button>',
      };
    }
    if (m.phase === 'done') {
      const r = m.res;
      return {
        title: '已删除', plain: '已删除',
        body: `<div class="done-box">${ic('check')}<div><b>「${esc(m.name)}」已删除。</b><div class="mut">Airtable 的行和 Supabase 里的源都没有了；已发布过的历史版本还在 prompt_versions 里（状态 RETIRED）。</div></div></div>
          ${pushStepsHTML(m)}
          ${r.unused.length ? `<div class="pblock"><div class="pb-h">${ic('info')}现在没人用的共享块（${r.unused.length}）</div><div class="mut sm">${r.unused.map(esc).join('、')} —— 它们还在共享库里，需要的话去那里删掉。</div></div>` : ''}`,
        foot: '<button class="btn primary" data-act="modal-close">关闭</button>',
      };
    }
    const T = byId(m.tid);
    if (!T) return { title: '删除 prompt', plain: '删除 prompt', body: '<div class="empty-s">这个 prompt 已经不在了。</div>', foot: '<button class="btn primary" data-act="modal-close">关闭</button>' };
    const info = delInfo(T, m.active);
    const test = !isProd(T.marketplace);
    const needRetire = info.active.length > 0;
    const ready = !needRetire;
    const rem = S.sb.docs['prompt:' + T.id];
    const lonely = info.blocks.filter(b => blockUsers(b).every(u => u.T === T));

    if (m.phase === 'confirm2') {
      const match = m.typed.trim() === T.name;
      return {
        title: `再确认一次 · 删除「${esc(T.name)}」`, plain: '再确认',
        body: `<div class="errline">${ic('err')}这一步不能撤销。输入这个 prompt 的名字来确认：<code>${esc(T.name)}</code></div>
          <input class="inp" data-in="del-typed" data-autofocus value="${esc(m.typed)}" placeholder="${esc(T.name)}" autocomplete="off" spellcheck="false">
          <div class="willdo">${info.inAirtable ? `<div class="wd"><span class="del">${ic('trash')}</span><div>Airtable Prompt Manager 的 <b>#${T.code}</b> 行</div></div>` : ''}
            <div class="wd"><span class="del">${ic('trash')}</span><div>Supabase 里这个 prompt 的源（<code>prompt:${esc(T.id)}</code>${rem ? ' · rev ' + rem.rev : ''}）</div></div></div>`,
        foot: `<button class="btn" data-act="del-back">返回</button><span class="sp"></span><button class="btn primary danger" id="del-go" data-act="del-go" ${match ? '' : 'disabled'}>${ic('trash')}永久删除</button>`,
      };
    }

    const retireBlock = needRetire
      ? `<div class="errline">${ic('err')}<div>Supabase 里它现在有<b>线上版本</b>（${esc(activeText(info.active))}）。直接删掉 Airtable 的行，会留下一个没人管、还占着 Scope 的版本：sync-prompts 会把它报成 orphan，还可能让别的 prompt 发布失败。所以<b>必须先停用（retire）</b>。</div></div>
        <div class="willdo"><div class="wd"><span class="add">1</span><div>Scope 改成 <code>REMOVE — retire this prompt (no new version)</code></div></div>
          <div class="wd"><span class="add">2</span><div>只写 Airtable 的 Scope 和 Publish 两个字段，不动别的内容</div></div>
          <div class="wd"><span class="add">3</span><div>sync-prompts 认出这一行 → <code>prompt_retire_pair</code> → 线上版本变成 RETIRED（历史记录保留）</div></div></div>
        ${test ? '' : `<div class="confirm"><span>这是生产 marketplace。输入 <code>${esc(T.marketplace)}</code> 确认停用：</span><input class="inp" data-in="del-retire-confirm" value="${esc(m.retireConfirm)}" placeholder="${esc(T.marketplace)}" autocomplete="off"></div>`}
        <div><button class="btn primary" id="del-retire" data-act="del-retire" ${delRetireOk(m) ? '' : 'disabled'}>${ic('zap')}停用并 Publish</button></div>`
      : `<div><span class="okt">✓ Supabase 里没有线上版本</span> <span class="mut">${T.retired ? '（已经是停用状态）' : info.inAirtable ? '（从来没有 Publish 过，或已经停用）' : '（这个 prompt 还没推送过）'}，不需要停用。</span></div>`;

    const loss = info.loss.length
      ? `<div class="pblock warnb"><div class="pb-h">${ic('warn')}删掉它之后，这些 Scope 没有 prompt 了</div>
          <div class="mut sm">${info.loss.map(x => x === ALL_SCOPE ? 'All categories（兜底）' : esc(x)).join('、')}${info.loss.includes(ALL_SCOPE) ? ' —— 「All categories」是兜底：没有更具体的 prompt 命中的产品，会生成失败。' : ''}</div></div>` : '';

    return {
      title: `删除 prompt：${esc(T.name)}`, plain: '删除 prompt', wide: true,
      body: `<div class="mnote">删除是<b>永久</b>的。流程：<b>先停用（retire scope）</b>，再<b>确认两次</b>（勾选清单 → 输入名字）。</div>
        <div class="pblock"><div class="pb-h">${ic('zap')}第 1 步 · 先停用（Retire scope）</div>${retireBlock}</div>
        <div class="pblock${ready ? '' : ' dis'}"><div class="pb-h">${ic('trash')}第 2 步 · 删除会做什么</div>
          <div class="willdo">
            <div class="wd"><span class="del">${ic('trash')}</span><div>${info.inAirtable ? `Airtable Prompt Manager 的 <b>#${T.code}</b> 行（直接删除）` : '<span class="mut">Airtable 里没有这一行（还没推送过，或已经被删），跳过</span>'}</div></div>
            <div class="wd"><span class="del">${ic('trash')}</span><div>Supabase 里这个 prompt 的源（<code>prompt_assistant_docs</code>${rem ? ' · rev ' + rem.rev : ''}）</div></div>
            <div class="wd"><span class="ok">${ic('check')}</span><div><b>不会删</b>：Supabase 里已发布过的历史版本（<code>prompt_versions</code>，状态 RETIRED，留作记录）</div></div>
            ${info.groups.length ? `<div class="wd"><span class="add">${ic('minus')}</span><div>从 ${info.groups.length} 个分组里移出：${info.groups.map(g => esc(g.name)).join('、')}</div></div>` : ''}
            ${info.forks.length ? `<div class="wd"><span class="add">${ic('minus')}</span><div>${info.forks.length} 个测试副本（${info.forks.map(f => esc(f.name)).join('、')}）会失去「派生自」，不会被删</div></div>` : ''}
            ${info.blocks.length ? `<div class="wd"><span class="ok">${ic('check')}</span><div>它用到的 ${info.blocks.length} 个共享块不会被删，别的 prompt 继续用${lonely.length ? `；<b>${lonely.map(b => esc(b.name)).join('、')}</b> 只有它在用，删完会没人用（可以之后在共享库里清理）` : ''}</div></div>` : ''}
          </div>${loss}
          <label class="chk${ready ? '' : ' off'}"><input type="checkbox" data-ch="del-ack" ${m.ack ? 'checked' : ''} ${ready ? '' : 'disabled'}>我看过上面的清单，知道删除不能撤销（第一次确认）</label></div>`,
      foot: `<button class="btn" data-act="modal-close">取消</button><span class="sp"></span><button class="btn primary danger" id="del-next" data-act="del-next" ${ready && m.ack ? '' : 'disabled'}>继续 →</button>`,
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
        <div class="sc-b"><span class="badge ${test ? 'test' : 'prod'}">${test ? '测试' : '生产'}</span><span class="badge">${t.calls === 2 ? '2 calls' : '1 call'}</span><span class="badge">${esc(scopeText(t))}</span></div>
        <div class="sc-s">${t.calls === 2 ? `Call 1 ${n1} 格 · Call 2 ${n2} 格` : `单次调用 ${n1} 格`} · ${esc(t.c1.model || '—')}</div></label>`;
    }).join('');
  const blank = `<label class="scard blank${!m.from ? ' on' : ''}"><input type="radio" name="new-from" data-ch="new-from" value="" ${!m.from ? 'checked' : ''}>
    <div class="sc-t"><b>空白骨架</b></div><div class="sc-s">只有一个 ROLE 格子、一个最小的 Schema，从头写。</div></label>`;
  return blank + (cards || '<div class="empty-s">没有匹配的模板。</div>');
}

/* ---------- "new template" helpers ---------- */
const newBase = m => (m.mp === '__new__' ? (m.mpName.trim() || '新marketplace') : m.mp);
function newMarketplace(m) {
  const b = newBase(m);
  return m.env === 'test' || m.mp === '__new__' ? b + '-' + (m.suffix.trim() || '…') : b;
}
const newDefaultName = m => (m.env === 'test' || m.mp === '__new__' ? newMarketplace(m) : newBase(m) + '-all');
function newProblem(m) {
  if (m.mp === '__new__' && !m.mpName.trim()) return '请填新 marketplace 的名字';
  const isTest = m.env === 'test' || m.mp === '__new__';
  if (isTest && !/^[A-Za-z0-9._-]+$/.test(m.suffix.trim())) return '测试后缀只能用字母、数字、点、下划线、短横线，且不能为空';
  if (!m.scopes.length) return '请选择 Scope';
  const clash = scopeConflicts({ id: '_new', marketplace: newMarketplace(m), retired: false, scopes: m.scopes });
  if (clash.length) return '和「' + clash[0].U.name + '」的 Scope 重叠（' + clash[0].shared.join('、') + '）。换一个 Scope，或先停用那一行。';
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
  if (!name) return '请填字段名';
  if (!validName(name)) return '名字只能用字母、数字和下划线，且不能以数字开头';
  const parent = m.where === 'child' ? m.parent : '';
  if (nodesOf(byId(m.tid), m.stage).some(n => n.parent === parent && n.name === name)) return '已经有一个叫「' + name + '」的字段' + (parent ? '（在 ' + parent + ' 下）' : '');
  if (m.kind === 'object') {
    const k = afChildren(m);
    if (!k.length) return '对象字段要至少写一个子字段名';
    if (!k.every(validName)) return '子字段名只能用字母、数字和下划线';
    if (new Set(k).size !== k.length) return '子字段名有重复';
    return '';
  }
  const num = k => (String(m[k]).trim() === '' ? null : Number(m[k]));
  const pairs = m.kind === 'text' ? [['cmin', 'cmax']] : [['imin', 'imax'], ['icmin', 'icmax']];
  for (const [x, y] of pairs) { const p = num(x), q = num(y); if (p != null && q != null && p > q) return '最小值不能大于最大值'; }
  return '';
}
