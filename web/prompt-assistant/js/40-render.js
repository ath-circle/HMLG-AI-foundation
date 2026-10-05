/* ============================================================
   Rendering: left rail, editor, right panel.
   Plain template strings + event delegation (see 60-actions.js).
   ============================================================ */

/* ---------- token styling ---------- */
// backdrop under the textarea: same glyph widths, only background colours differ
// a shared block's text in its editor: JSON for a schema, prose otherwise
const hlBlock = (text, pos) => (pos === 'schema' ? hlJson(text) : hl(text, pos));
function hl(text, pos) {
  const t = String(text);
  const re = /(⟦[^⟧\n]*⟧)|(\{\{[^}\n]*\}\})|(\{\w+\})/g;
  let out = '', last = 0, m;
  while ((m = re.exec(t))) {
    out += esc(t.slice(last, m.index));
    const cls = m[1] ? (m[1].charAt(1) === '@' ? 'tk-b' : 'tk-v') : m[2] ? 'tk-w' : pos === 'user' ? 'tk-s' : 'tk-l';
    out += '<mark class="' + cls + '">' + esc(m[0]) + '</mark>';
    last = m.index + m[0].length;
  }
  return out + esc(t.slice(last)) + '\n';
}
// the same for JSON: variables, keys and numbers stand out
function hlJson(text) {
  const t = String(text);
  const re = /(⟦[^⟧\n]*⟧)|("(?:\\.|[^"\\\n])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  let out = '', last = 0, m;
  while ((m = re.exec(t))) {
    out += esc(t.slice(last, m.index));
    if (m[1]) out += '<mark class="tk-v">' + esc(m[1]) + '</mark>';
    else if (m[2]) out += (m[3] ? '<span class="jk">' + esc(m[2]) + '</span>' + esc(m[3]) : esc(m[2]));
    else out += '<span class="jn">' + esc(m[4]) + '</span>';
    last = m.index + m[0].length;
  }
  return out + esc(t.slice(last)) + '\n';
}

// readable chips for collapsed cells and the preview
function chipify(text, T, mode, pos, stage) {
  const t = String(text);
  const re = /(⟦([^⟧\n]*)⟧)|(\{\{[^}\n]*\}\})|(\{\w+\})/g;
  let out = '', last = 0, m;
  while ((m = re.exec(t))) {
    out += esc(t.slice(last, m.index));
    if (m[1]) {
      const name = m[2], val = resolveToken(name, T, stage || 'c1');
      const isBlk = name.charAt(0) === '@';
      if (mode === 'preview') out += val == null ? '<span class="chip w" title="这个变量没有定义">' + esc(m[1]) + '</span>' : isBlk ? '<span class="rv blk" title="共享块 ' + esc(name) + '">' + esc(val) + '</span>' : '<span class="rv" title="变量 ' + esc(name) + '">' + esc(val) + '</span>';
      else if (val == null) out += '<span class="chip w" title="' + (isBlk ? '找不到这个共享块，或这个 prompt 不在它的范围里' : '这个变量没有定义') + '">' + esc(m[1]) + '</span>';
      else if (isBlk) out += '<span class="chip b" title="共享块（' + esc(val.split('\n').length) + ' 行）：改它会同时改到所有用它的 prompt">' + esc(name) + '</span>';
      else if (name.startsWith('limit:')) out += '<span class="chip v" title="变量 ' + esc(name) + '">' + esc(val) + '</span>';
      else if (name.startsWith('in:')) out += '<span class="chip v" title="Call 1 输出的字段名（引用）：' + esc(name.slice(3)) + '">←' + esc(val) + '</span>';
      else out += '<span class="chip v" title="变量 ' + esc(name) + '（' + esc(val.split('\n').length) + ' 行）">@' + esc(name.replace(/^(fields|enum|field):/, '$1·')) + '</span>';
    } else if (m[3]) out += '<span class="chip w" title="没有任何程序会填它">' + esc(m[3]) + '</span>';
    else if (pos === 'user') out += '<span class="chip s" title="生成时替换成这个型号的真实数据">' + esc(m[4]) + '</span>';
    else out += '<span class="lit" title="System Prompt 不会替换花括号：模型看到的就是字面的 ' + esc(m[4]) + '">' + esc(m[4]) + '</span>';
    last = m.index + m[0].length;
  }
  return out + esc(t.slice(last));
}

function autosize(ta) { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 2 + 'px'; }

/* ---------- left rail ---------- */
function railItem(T) {
  const st = status(T);
  const test = !isProd(T.marketplace);
  const from = T.forkedFrom && byId(T.forkedFrom) ? '<span class="mut">↳ 派生自 ' + esc(byId(T.forkedFrom).name) + '</span>' : '';
  return `<button class="ritem${T.id === S.sel ? ' on' : ''}${test ? ' nested' : ''}" data-act="pick" data-id="${T.id}">
    <div class="r1"><span class="rname">${esc(T.name)}</span><span class="rcode">${T.code ? '#' + T.code : '新'}</span></div>
    <div class="r2"><span class="badge ${test ? 'test' : 'prod'}">${test ? '测试' : '生产'}</span><span class="badge">${T.calls === 2 ? '2 calls' : '1 call'}</span><span class="badge">${esc(scopeText(T))}</span></div>
    <div class="r3"><i class="dot ${st.k}"></i>${st.label}${from ? ' ' + from : ''}</div>
  </button>`;
}

function railBases() {
  const bases = [];
  S.tpls.forEach(T => { if (!bases.includes(T.base)) bases.push(T.base); });
  bases.sort((a, b) => { const ia = PROD.indexOf(a), ib = PROD.indexOf(b); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib); });
  return bases;
}
function railListHTML() {
  const f = S.rail, q = f.q.trim().toLowerCase();
  const vis = T => (!f.mp || T.base === f.mp)
    && (!f.env || (f.env === 'prod') === isProd(T.marketplace))
    && (!f.calls || String(T.calls) === f.calls)
    && (!q || (T.name + ' ' + T.marketplace + ' ' + (T.code || '')).toLowerCase().includes(q));
  const groups = railBases().map(b => {
    const list = S.tpls.filter(T => T.base === b && vis(T))
      .sort((x, y) => (isProd(y.marketplace) - isProd(x.marketplace)) || ((x.code || 999) - (y.code || 999)));
    return list.length ? `<div class="rgroup"><div class="rgh">${esc(b)} <span class="count">${list.length}</span></div>${list.map(railItem).join('')}</div>` : '';
  }).join('');
  return groups || '<div class="empty-s">没有符合条件的模板。</div>';
}

// one line for the field manager's button in the rail: what the open prompt has
function fieldManagerSummary() {
  const T = cur();
  if (!T) return '改名 · 删除 · 加字段 · 改可选值';
  const nodes = ['c1'].concat(T.calls === 2 ? ['c2'] : []).flatMap(st => nodesOf(T, st));
  return nodes.length + ' 个字段 · ' + nodes.filter(n => n.enum).length + ' 个有可选值 · 改名 / 删除 / 加字段 / 改可选值';
}
function renderRail() {
  const f = S.rail;
  const bases = railBases();
  const groups = railListHTML();
  const seg = (k, opts) => `<div class="seg sm">${opts.map(([v, l]) => `<button class="${f[k] === v ? 'on' : ''}" data-act="rail-f" data-k="${k}" data-v="${v}">${l}</button>`).join('')}</div>`;
  $('#rail').innerHTML = `
    <div class="rail-top">
      <div class="rail-hd"><h2>Prompt 模板</h2><span class="count">${S.tpls.length}</span><span class="sp"></span>
        <button class="btn sm primary" data-act="new-open">${ic('plus')}新建</button></div>
      <div class="searchbox">${ic('search')}<input class="inp" placeholder="搜索名称 / marketplace / Prompt Code" data-in="rail-q" value="${esc(f.q)}"></div>
      <div class="rail-f">
        <div class="chiprow"><button class="fchip${!f.mp ? ' on' : ''}" data-act="rail-f" data-k="mp" data-v="">全部</button>${bases.map(b => `<button class="fchip${f.mp === b ? ' on' : ''}" data-act="rail-f" data-k="mp" data-v="${esc(b)}">${esc(b)}</button>`).join('')}</div>
        <div class="frow"><span class="fl">环境</span>${seg('env', [['', '全部'], ['prod', '生产'], ['test', '测试']])}<span class="fl">调用</span>${seg('calls', [['', '全部'], ['1', '1'], ['2', '2']])}</div>
      </div>
    </div>
    <div class="rail-list">${groups}</div>
    <div class="rail-lib"><button class="libbtn fm" data-act="fields-open">${ic('list')}<span><b>字段管理</b><small>${fieldManagerSummary()}</small></span></button><button class="libbtn" data-act="lib-open">${ic('link')}<span><b>共享库</b><small>${S.blocks.length} 个共享块 · ${S.groups.length} 个分组 · 一处改，所有用到的 prompt 一起变</small></span></button></div>
    <div class="rail-ft"><button class="btn sm" data-act="refresh-at" title="重新读一遍 Airtable：别人在 Airtable 里改的、新加的行都会出现">${ic('refresh')}刷新 Airtable</button><span class="mut sm" id="at-stamp">${S.atStamp ? '读取于 ' + esc(S.atStamp) : ''}</span></div>`;
}

/* ---------- editor: header ---------- */
function headHTML(T) {
  const st = status(T);
  const test = !isProd(T.marketplace);
  const nChanged = S.at[T.id] ? changedKeys(toAirtable(T), S.at[T.id]).length : 0;
  const acts = [];
  if (!test) acts.push(`<button class="btn" data-act="fork-open">${ic('branch')}Fork 成测试</button>`);
  if (test && T.forkedFrom && byId(T.forkedFrom)) acts.push(`<button class="btn" data-act="promote-open">${ic('merge')}合回生产</button>`);
  acts.push(`<button class="btn primary" data-act="push-open">${ic('upload')}推到 Airtable${nChanged ? ` <span class="pill" id="push-n">${nChanged}</span>` : '<span class="pill" id="push-n" hidden></span>'}</button>`);
  return `<div class="mhead">
    <div class="mh1">
      <button class="ib railbtn" data-act="rail-toggle" aria-label="模板列表">${ic('menu')}</button>
      <input class="name-inp" data-in="name" value="${esc(T.name)}" spellcheck="false" aria-label="Prompt Name">
      <span class="mcode">${T.code ? 'Prompt Code #' + T.code : '新建 · 推送后分配 Prompt Code'}</span>
      <span class="sp"></span>
      <span class="stchip ${st.k}" id="st-chip"><i class="dot ${st.k}"></i>${st.label}</span>${sbChipHTML(T)}
    </div>
    <div class="mh2">
      <div class="facets">
        <span class="fc"><b>Marketplace</b>${esc(T.base)}</span>
        <span class="fc"><b>环境</b><span class="badge ${test ? 'test' : 'prod'}">${test ? '测试' : '生产'}</span></span>
        <button class="fc fcb" data-act="scope-open" title="点击选择 Scope"><b>Scope</b>${esc(scopeText(T))}${ic('chev')}</button>
        <span class="fc"><b>调用</b><span class="seg sm"><button class="${T.calls === 1 ? 'on' : ''}" data-act="calls" data-n="1">1 call</button><button class="${T.calls === 2 ? 'on' : ''}" data-act="calls" data-n="2">2 calls</button></span></span>
        ${test ? `<span class="fc" title="写进 Airtable 的 Marketplace 字段的值"><b>Airtable</b><code>${esc(T.marketplace)}</code></span>` : ''}
      </div>
      <div class="acts">${acts.join('')}<button class="btn ghost dangert" data-act="del-open" title="先停用（retire scope），再确认两次，才会删除">${ic('trash')}删除…</button></div>
    </div>
    ${T.orphan ? `<div class="demo-note warn">${ic('warn')}Airtable 的 Prompt Manager 里已经没有这一行了（可能被人删掉）。再「推到 Airtable」会新建一行，Prompt Code 会换成新的。<span class="sp"></span><button class="btn xs" data-act="del-open">不要了，删掉这个 prompt…</button></div>` : ''}
    ${T.unsplit ? `<div class="demo-note">${ic('info')}这个 prompt 里有 ${T.unsplit} 个字段没法按「# 标题」拆成格子而不改动原文，已经整段放进了一格（推送出去的内容和 Airtable 里的一字不差）。</div>` : ''}
    ${T.retired ? `<div class="demo-note warn">${ic('lock')}这一行在 Airtable 里是「停用」状态（Scope 指向 REMOVE 行）。它现在不会生效；重新选一个 Scope 才会启用。<span class="sp"></span><button class="btn xs" data-act="del-open">删除这个 prompt…</button></div>` : ''}
  </div>`;
}

function tabsHTML(T) {
  if (T.calls === 1) {
    return `<div class="tabs"><button class="tab on" data-act="stage" data-s="c1">单次调用 <small>1 call</small></button>
      <span class="tabnote">Call 1 的字段就是整个 prompt；Call 2 的 Validation Rules 仍然生效</span></div>`;
  }
  return `<div class="tabs">
    <button class="tab${S.stage === 'c1' ? ' on' : ''}" data-act="stage" data-s="c1">Call 1 · 规划内容 <small>SELECT</small></button>
    <button class="tab${S.stage === 'c2' ? ' on' : ''}" data-act="stage" data-s="c2">Call 2 · 写文案 <small>WRITE</small></button></div>`;
}

/* ---------- editor: sections ---------- */
function secWrap(key, title, meta, body, extra) {
  const closed = S.closed.has(key);
  return `<section class="sec" data-sec="${key}">
    <header class="sec-h" data-act="sec-toggle" data-key="${key}"><span class="caret${closed ? '' : ' down'}">${ic('chev')}</span><h3>${title}</h3>
      <span class="meta" data-meta="${key}">${meta || ''}</span><span class="sp"></span>${extra || ''}</header>
    ${closed ? '' : `<div class="sec-b">${body}</div>`}</section>`;
}

function cellMeta(T, stage, pos) {
  const cells = T[stage][pos] || [];
  return `${cells.filter(c => c.enabled).length}/${cells.length} 格 · ${fmt(asm(T, cells, stage).length)} 字符`;
}

function scanFlags(T, cell, pos, stage) {
  return {
    dbl: doubleIn(cell.text).length,
    lit: pos === 'user' ? 0 : slotsIn(resolveVars(cell.text, T, stage)).length,
    unk: varsIn(cell.text).filter(v => !tokenResolves(v, T, stage)).length,
  };
}

// small chips: which variables this cell uses and what they currently are
function cellVarsLine(T, stage, c) {
  if (soleBlock(c)) return '';   // the banner above the editor already says it
  const seen = new Set(), chips = [];
  for (const t of tokensIn(c.text)) {
    if (seen.has(t.name)) continue;
    seen.add(t.name);
    const v = resolveToken(t.name, T, stage);
    if (t.name.charAt(0) === '@') {
      const b = blockByName(t.name);
      chips.push(`<span class="chip ${v == null ? 'w' : 'b'}" title="共享块">${esc(t.name)}</span>${b ? `<span class="mut">${v == null ? '这个 prompt 不在它的范围里' : usedTemplates(blockUsers(b)).length + ' 个 prompt 共用'}</span><button class="lnk" data-act="lib-open" data-bid="${b.id}">编辑共享内容</button><button class="lnk" data-act="cell-expand" data-id="${c.id}" data-name="${esc(t.name)}">展开成本地文字</button>` : '<span class="mut">找不到</span>'}`);
      continue;
    }
    const short = v == null ? '未定义' : v.includes('\n') ? v.split('\n').length + ' 行' : v;
    chips.push(`<span class="chip ${v == null ? 'w' : 'v'}" title="${esc(t.name)}">${esc(t.name.replace(/^limit:/, ''))} = ${esc(short)}</span>`);
  }
  return chips.length ? `<div class="varsline"><span class="mut">本格用到的变量：</span>${chips.join('')}</div>` : '';
}

/* ---------- pending field sync, per render ---------- */
const _fsCache = {};
function clearFsCache() { for (const k of Object.keys(_fsCache)) delete _fsCache[k]; }
function fsFor(T, stage) {
  const k = T.id + '|' + stage;
  if (!_fsCache[k]) _fsCache[k] = { sync: fieldSync(T, stage), props: proposeFields(T, stage) };
  return _fsCache[k];
}
// what the System Prompt says about fields that the Output Schema does not (yet) say, and the reverse
function cellPropsHTML(T, stage, c) {
  if (!(T[stage].system || []).includes(c)) return '';
  const fs = fsFor(T, stage);
  const rows = [];
  const adds = fs.sync.adds.filter(a => a.cell === c);
  const fills = fs.sync.fills.filter(a => a.cell === c);
  if (adds.length) {
    const names = Array.from(new Set(adds.map(a => a.name)));
    rows.push(`<div class="cp add">${ic('plus')}<div>清单里写了 <b>${names.map(esc).join('、')}</b>，Output Schema 里还没有。${S.autoField ? '离开这一格时会<b>自动补进去</b>（可撤销）。' : ''}</div><button class="btn xs primary" data-act="sync-fields" data-stage="${stage}" data-id="${c.id}">补进 Output Schema</button></div>`);
  }
  if (fills.length) {
    const names = Array.from(new Set(fills.map(a => a.name)));
    rows.push(`<div class="cp fill">${ic('list')}<div>Output Schema 里有 <b>${names.map(esc).join('、')}</b>，这一格的清单里没写。</div><button class="btn xs" data-act="sync-fields" data-stage="${stage}" data-id="${c.id}">补进这一格的清单</button></div>`);
  }
  for (const p of fs.props.filter(x => x.cell === c)) {
    rows.push(`<div class="cp add">${ic('plus')}<div>这一格像是在新增字段 <b>${esc(p.name)}</b>（${p.children.map(esc).join('、')}），Output Schema 里还没有。</div><button class="btn xs primary" data-act="prop-apply" data-stage="${stage}" data-id="${c.id}">新增字段 ${esc(p.name)}</button></div>`);
  }
  return rows.length ? `<div class="cprop" data-cprop="${c.id}">${rows.join('')}</div>` : `<div class="cprop" data-cprop="${c.id}" hidden></div>`;
}

function cellFooterHTML(T, stage, pos, c) {
  const parts = [];
  const sb = soleBlock(c);
  if (pos === 'system' || pos === 'optim') {
    const groups = variableOptions(T, stage);
    parts.push(`<select class="sel xs" data-ch="ins-var" data-id="${c.id}" title="把数字 / 字段清单换成跟 Schema 联动的变量"><option value="">插入变量…</option>${groups.map(g => `<optgroup label="${esc(g.label)}">${g.opts.map(o => `<option value="${esc(o.v)}">${esc(o.label)}</option>`).join('')}</optgroup>`).join('')}</select>`);
  }
  if (pos === 'system') {
    const nodes = nodesOf(T, stage);
    if (nodes.length) {
      const auto = autoBind(c.title, nodes);
      parts.push(`<label class="fbind">对应字段 <select class="sel xs" data-ch="cell-field" data-id="${c.id}"><option value=""${c.field === '' ? ' selected' : ''}>自动：${auto ? esc(auto.path) : '无'}</option><option value="-"${c.field === '-' ? ' selected' : ''}>无（这一格不讲某个字段）</option>${nodes.map(n => `<option value="${esc(n.path)}"${c.field === n.path ? ' selected' : ''}>${'　'.repeat(n.depth)}${esc(n.name)}</option>`).join('')}</select></label>`);
    }
    parts.push(`<button class="btn xs" data-act="cell-newfield" data-id="${c.id}" title="在这一格里新增一个输出字段：Output Schema、Validation、Call 2 一起跟上">${ic('plus')}新字段…</button>`);
  }
  if (pos === 'user') {
    const names = stage === 'c2' ? ['content_plan'] : ['existing_long_description', 'existing_features', 'additional_verified_facts', 'attributes'].concat(T.c1.facts.filter(f => !['features', 'long_description'].includes(f)));
    parts.push(`<select class="sel xs" data-ch="ins-slot" data-id="${c.id}"><option value="">插入 {slot}…</option>${names.map(n => `<option>${esc(n)}</option>`).join('')}</select>`);
  }
  if (!sb) {
    const bl = blocksFor(T, stage, pos);
    if (bl.length) parts.push(`<select class="sel xs blk" data-ch="ins-block" data-id="${c.id}" title="在光标处插入一个共享块的引用"><option value="">插入共享块…</option>${bl.map(b => `<option value="${esc(b.name)}">${esc(b.name)}</option>`).join('')}</select>`);
    if (!hasBlockTokens(c.text) && c.text.trim()) parts.push(`<button class="btn xs blk" data-act="cell-share" data-sp="${stage}.${pos}" data-id="${c.id}" title="把这一格放进共享库：整个 marketplace 或一个分组里的 prompt 共用同一份，改一处全部更新">${ic('link')}设为共享块…</button>`);
    parts.push(`<button class="btn xs" data-act="copycell-open" data-sp="${stage}.${pos}" data-id="${c.id}" title="用另一个模板里的这一格替换它的内容">${ic('download')}从其它模板替换…</button>`);
  }
  return `<div class="ed-f">${parts.join('')}</div>${cellVarsLine(T, stage, c)}${cellPropsHTML(T, stage, c)}`;
}

function blockBannerHTML(T, c, sb) {
  const users = blockUsers(sb);
  const tpls = usedTemplates(users);
  const names = tpls.map(t => esc(t.name)).join('、');
  const probs = blockProblems(sb);
  return `<div class="blk-banner">${ic('link')}<div><div><b>共享块</b> <code>${esc(sb.name)}</code></div>
      <div class="sm">范围：${esc(scopeLabel(sb))} · 被 <b>${tpls.length}</b> 个 prompt 使用：${names}。<b>在下面改，上面这些 prompt 会一起变。</b></div>
      ${probs.length ? `<div class="sm bprob">${probs.map(p => `<div>${ic('warn')}${esc(p.text)}</div>`).join('')}</div>` : ''}</div>
    <div class="bb-a"><button class="btn xs" data-act="cell-detach" data-id="${c.id}" title="这一格变回本地文字，之后改它不再影响别的 prompt">断开成本地副本</button><button class="btn xs" data-act="lib-open" data-bid="${sb.id}">共享库</button></div></div>`;
}

function cellHTML(T, stage, pos, c) {
  const open = S.open.has(c.id);
  const sb = soleBlock(c);
  const inlineBlk = !sb && hasBlockTokens(c.text);
  const peers = sb || inlineBlk ? [] : sharedPeers(T, stage, pos, c);
  const fl = scanFlags(T, c, pos, stage);
  const len = resolveVars(c.text, T, stage).length;
  const bound = pos === 'system' ? boundNode(c, nodesOf(T, stage)) : null;
  const badges = [];
  if (sb) badges.push(`<span class="badge blk" title="${esc(sb.name)}：${esc(scopeLabel(sb))}">🔗 共享 · ${usedTemplates(blockUsers(sb)).length} 个 prompt</span>`);
  else if (inlineBlk) badges.push('<span class="badge blk" title="这一格里引用了共享块">🔗 含共享块</span>');
  if (bound) badges.push(`<span class="badge fld" title="这一格讲的是输出字段「${esc(bound.path)}」">⇢ ${esc(bound.path)}</span>`);
  if (peers.length) badges.push(`<span class="badge shared" title="其它 marketplace 的生产模板里有同样的一格：${esc(peers.map(p => p.U.name).join('、'))}">共用 · ${peers.length}</span>`);
  if (fl.dbl) badges.push('<span class="badge warn" title="含 {{…}}：没有任何程序会填它">{{ }}</span>');
  if (fl.lit) badges.push('<span class="badge lit" title="含 {…}：System Prompt 不替换花括号，原样发出">{ } 原样</span>');
  if (fl.unk) badges.push('<span class="badge bad" title="含没有定义的变量">变量未定义</span>');
  let h = `<div class="cell${open ? ' open' : ''}${c.enabled ? '' : ' off'}${sb ? ' isblk' : ''}" data-cell="${c.id}" data-sp="${stage}.${pos}">
    <div class="cell-h">
      <span class="grip" draggable="true" data-drag="${c.id}" title="拖动排序">${ic('grip')}</span>
      <button class="ib caret${open ? ' down' : ''}" data-act="cell-toggle" data-id="${c.id}" aria-label="展开 / 收起">${ic('chev')}</button>
      <span class="hash">#</span><input class="ttl" data-in="cell-title" data-id="${c.id}" value="${esc(c.title)}" placeholder="（无标题）" spellcheck="false">
      ${badges.join('')}<span class="sp"></span>
      <span class="cnt" data-cnt="${c.id}">${fmt(len)} 字符</span>
      <label class="tog" title="${c.enabled ? '启用中：会进入推送内容' : '已停用：不会进入推送内容'}"><input type="checkbox" data-ch="cell-enable" data-id="${c.id}" ${c.enabled ? 'checked' : ''}><i></i></label>
      <button class="ib" data-act="cell-up" data-id="${c.id}" title="上移" aria-label="上移">${ic('up')}</button>
      <button class="ib" data-act="cell-down" data-id="${c.id}" title="下移" aria-label="下移">${ic('down')}</button>
      <button class="ib" data-act="cell-dup" data-id="${c.id}" title="复制这一格" aria-label="复制">${ic('copy')}</button>
      <button class="ib danger${S.delArm === c.id ? ' arm' : ''}" data-act="cell-del" data-id="${c.id}" title="${S.delArm === c.id ? '再点一次确认删除' : '删除'}" aria-label="删除">${S.delArm === c.id ? '<span class="armt">确认?</span>' : ic('trash')}</button>
    </div>`;
  if (open) {
    if (sb) {
      h += blockBannerHTML(T, c, sb)
        + `<div class="ed blk"><pre class="bd" aria-hidden="true">${hlBlock(sb.text, pos)}</pre><textarea data-in="block-text" data-ch="cell-commit" data-bid="${sb.id}" data-id="${c.id}" data-pos="${pos}" spellcheck="false" rows="3">\n${esc(sb.text)}</textarea></div>${cellFooterHTML(T, stage, pos, c)}`;
    } else {
      h += `<div class="ed"><pre class="bd" aria-hidden="true">${hl(c.text, pos)}</pre><textarea data-in="cell-text" data-ch="cell-commit" data-id="${c.id}" data-pos="${pos}" spellcheck="false" rows="3">\n${esc(c.text)}</textarea></div>${cellFooterHTML(T, stage, pos, c)}`;
    }
    if (peers.length && c.text !== c.orig) {
      h += `<div class="shared-banner">${ic('link')}<div>这一格和其它 ${peers.length} 个 marketplace 的模板原本一字不差：<b>${esc(peers.map(p => p.U.name).join('、'))}</b>。你改的只影响当前模板，除非同步过去。</div>
        <button class="btn xs" data-act="cell-sync" data-id="${c.id}">同步到这 ${peers.length} 个模板</button></div>`;
    }
  } else if (sb) {
    h += `<div class="cell-pv" data-act="cell-toggle" data-id="${c.id}"><span class="chip b">${esc(sb.name)}</span> <span class="mut">${esc(sb.text.replace(/\s+/g, ' ').slice(0, 170))}${sb.text.length > 170 ? '…' : ''}</span></div>`;
  } else {
    h += `<div class="cell-pv" data-act="cell-toggle" data-id="${c.id}">${c.text.trim() ? chipify(c.text, T, 'cell', pos, stage) : '<span class="mut">（空）</span>'}</div>`;
  }
  return h + '</div>';
}

function addBar(T, stage, pos) {
  return `<div class="addbar"><button class="btn sm" data-act="cell-add" data-sp="${stage}.${pos}">${ic('plus')}添加一格</button>
    <button class="btn sm" data-act="copycell-open" data-sp="${stage}.${pos}">${ic('download')}从其它模板复制一格…</button></div>`;
}

function slotPanel(T) {
  const si = slotInfo(T);
  const ok = '<span class="okt">✓ 在白名单里</span>', bad = '<span class="badt">✗ 不在白名单里</span>';
  const rows = [];
  for (const s of si.slots) {
    if (s === 'attributes') rows.push(`<div class="srow"><span class="chip s">{attributes}</span><span>→ 把 ${T.c1.attrs.length} 个 Attribute 打包成一行 <span class="mut">${T.c1.attrs.length ? '' : '（白名单是空的 → 渲染成 (none)）'}</span></span></div>`);
    else if (s === 'additional_verified_facts') rows.push(`<div class="srow"><span class="chip s">{additional_verified_facts}</span><span>→ 把除 features / long_description 之外的 Fact 打包成一行 <span class="mut">（现在是 ${T.c1.facts.filter(f => !BUNDLE_EXCL.has(f)).length} 个）</span></span></div>`);
    else if (s === 'content_plan') continue;
    else {
      const real = ALIAS[s] || s;
      const known = DATA.facts.includes(real);
      rows.push(`<div class="srow"><span class="chip s">{${esc(s)}}</span><span>→ ${known ? esc(real) + (ALIAS[s] ? '（别名）' : '') : '<span class="badt">不是任何 Fact 的名字</span>'} ${known ? (T.c1.facts.includes(real) ? ok : bad) : ''}</span></div>`);
    }
  }
  return `<div class="slotp"><div class="slotp-h">${ic('link')}模板里的 slot ↔ Fact / Attribute 白名单（自动联动）</div>${rows.join('') || '<div class="mut">模板里没有 {slot}。</div>'}</div>`;
}

function cellsSection(T, stage, pos, title) {
  const cells = T[stage][pos] || [];
  let body = cells.length ? cells.map(c => cellHTML(T, stage, pos, c)).join('') : '<div class="empty-s">还没有格子。</div>';
  body += addBar(T, stage, pos);
  if (pos === 'user' && stage === 'c1') body += slotPanel(T);
  if (pos === 'user' && stage === 'c2') body += `<div class="slotp"><div class="slotp-h">${ic('link')}Call 2 的 slot</div><div class="srow"><span class="chip s">{content_plan}</span><span>→ Call 1 的输出（JSON）。两段式下 Call 2 只靠它拿内容，看不到原始 Fact。</span></div></div>`;
  return secWrap(stage + '.' + pos, title, cellMeta(T, stage, pos), body, '');
}

function wlSection(T) {
  const si = slotInfo(T);
  const chip = (kind, n) => {
    const used = kind === 'facts' ? si.factUsed(n) : si.attrUsed;
    return `<span class="wl ${used ? 'used' : 'unused'}" title="${used ? '模板里用到了' : '模板里没用到'}"><i class="dot ${used ? 'ok' : 'dirty'}"></i>${esc(n)}<button class="x" data-act="wl-remove" data-kind="${kind}" data-name="${esc(n)}" aria-label="移除 ${esc(n)}">${ic('x')}</button></span>`;
  };
  const body = `
    <div class="wl-row"><div class="wl-l">Fact for AI <small>${T.c1.facts.length} / ${DATA.facts.length}</small></div>
      <div class="wl-c">${T.c1.facts.map(n => chip('facts', n)).join('')}<button class="btn xs" data-act="wl-open" data-kind="facts">${ic('plus')}添加</button></div></div>
    <div class="wl-row"><div class="wl-l">Attributes for AI <small>${T.c1.attrs.length} / ${DATA.attrs.length}</small></div>
      <div class="wl-c">${T.c1.attrs.map(n => chip('attrs', n)).join('')}<button class="btn xs" data-act="wl-open" data-kind="attrs">${ic('plus')}添加</button></div></div>
    <div class="wl-row"><div class="wl-l">Required Any Of</div>
      <div class="wl-c">${T.c1.reqAny.length ? T.c1.reqAny.map(n => `<span class="wl"><i class="dot ok"></i>${esc(n)}</span>`).join('') : '<span class="mut">留空 = 白名单里任意一个有值，就调用 AI（默认）</span>'}</div></div>
    <div class="legend"><span><i class="dot ok"></i>模板里用到了</span><span><i class="dot dirty"></i>白名单里有、模板里没用 → 不会发给模型</span></div>`;
  return secWrap('c1.wl', 'Facts 与 Attributes 白名单', `${T.c1.facts.length} 个 Fact · ${T.c1.attrs.length} 个 Attribute`, body, '');
}

/* ---------- Output Schema / Validation Rules ---------- */
function outlineRows(node, depth, name, out) {
  const t = node.type || (node.properties ? 'object' : '');
  const bits = [];
  if (node.enum) bits.push('enum ' + node.enum.join(' | '));
  if (node.minLength != null || node.maxLength != null) bits.push((node.minLength == null ? '' : node.minLength) + '–' + (node.maxLength == null ? '' : node.maxLength) + ' 字符');
  if (node.minItems != null || node.maxItems != null) bits.push((node.minItems == null ? '' : node.minItems) + '–' + (node.maxItems == null ? '' : node.maxItems) + ' 条');
  const it = node.items;
  if (it && it.type !== 'object' && (it.minLength != null || it.maxLength != null)) bits.push('每条 ' + (it.minLength == null ? '' : it.minLength) + '–' + (it.maxLength == null ? '' : it.maxLength) + ' 字符');
  const typeLabel = t === 'array' && it ? 'array<' + (it.type || 'object') + '>' : Array.isArray(t) ? t.join('|') : t;
  if (name) out.push({ depth, name, type: typeLabel, note: bits.join(' · ') });
  const d = name ? depth + 1 : depth;
  if (node.properties) for (const [k, v] of Object.entries(node.properties)) outlineRows(v || {}, d, k, out);
  if (it && it.properties) for (const [k, v] of Object.entries(it.properties)) outlineRows(v || {}, d, k, out);
}

function schemaProblem(T, stage) {
  const txt = schemaText(T, stage);
  if (!txt.trim()) return '';
  const p = tryJSON(txt);
  return p.ok ? '' : p.err + (/⟦/.test(txt) ? '（里面有没定义的变量）' : '');
}
function schemaViewHTML(T, stage) {
  const bad = schemaProblem(T, stage);
  if (bad) return `<div class="errline">${ic('err')}JSON 有误：${esc(bad)}</div>`;
  const obj = schemaObj(T, stage);
  const rows = [];
  if (obj) outlineRows(obj, 0, '', rows);
  return `<div class="outline">${rows.map(r => `<div class="orow" style="padding-left:${r.depth * 16}px"><code class="on">${esc(r.name)}</code><span class="ot">${esc(r.type)}</span>${r.note ? `<span class="onote">${esc(r.note)}</span>` : ''}</div>`).join('') || '<span class="mut">（空）</span>'}</div>`;
}
// chips for the values of one enum field (rename / remove each) and a box to add one
function enumChipsHTML(n, stage) {
  const at = `data-stage="${stage}" data-path="${esc(n.path)}"`;
  return n.enum.map(v => typeof v !== 'string' ? `<span class="wl">${esc(String(v))}</span>`
      : `<span class="wl"><i class="dot ok"></i>${esc(v)}<button class="x" data-act="enum-rename" ${at} data-v="${esc(v)}" title="改名" aria-label="改名 ${esc(v)}">${ic('pencil')}</button><button class="x" data-act="enum-del" ${at} data-v="${esc(v)}" title="删除这个值" aria-label="删除 ${esc(v)}">${ic('x')}</button></span>`).join('')
    + `<input class="inp xs enum-new" data-ch="enum-add" ${at} placeholder="＋ 新值，回车" autocomplete="off" spellcheck="false" aria-label="给 ${esc(n.path)} 加一个值">`;
}
// the values of every enum field: chips to rename or remove one, and a box to add one
function enumEditorHTML(T, stage) {
  const nodes = nodesOf(T, stage).filter(n => n.enum);
  if (!nodes.length) return '';
  return `<div class="enumed"><div class="pb-h">${ic('list')}可选值 <small class="mut">加、改名、删：Schema 和文字里的 ⟦enum:…⟧ 清单一起变</small></div>${nodes.map(n => `<div class="enrow"><code>${esc(n.path)}</code>
    <span class="chiprow tight">${enumChipsHTML(n, stage)}</span></div>`).join('')}</div>`;
}
function schemaMetaHTML(T, stage) {
  if (schemaProblem(T, stage)) return '<span class="badt">JSON 有误</span>';
  const n = nodesOf(T, stage).length;
  const nv = tokensIn(schemaRaw(T, stage)).length;
  return n + ' 个字段' + (nv ? ' · ' + nv + ' 处变量' : '');
}

function jsonEd(attrs, text) {
  return `<div class="ed json"><pre class="bd" aria-hidden="true">${hlJson(text)}</pre><textarea ${attrs} spellcheck="false" rows="3">\n${esc(text)}</textarea></div>`;
}
function jsonVarSelect(T, stage, target) {
  const g = variableOptions(T, stage).find(x => x.label === '长度 / 条数');
  if (!g) return '<span class="mut sm">还没有变量：先在「字段与长度」里联动</span>';
  return `<select class="sel xs" data-ch="ins-var-json" data-target="${target}"><option value="">插入变量…</option>${g.opts.map(o => `<option value="${esc(o.v)}">${esc(o.label)}</option>`).join('')}</select>`;
}

function schemaSection(T, stage) {
  const key = stage + '.schema';
  const open = S.jsonOpen.has(key);
  const sb = schemaBlock(T, stage);
  const cell = schemaCell(T, stage);
  const blocks = blocksFor(T, stage, 'schema');
  const shareBar = sb ? '' : `<button class="btn xs blk" data-act="cell-share" data-sp="${key}" data-id="${cell.id}" title="把整份 Output Schema 放进共享库：别的 prompt 可以用同一份，改一处全部更新">${ic('link')}设为共享块…</button>
      ${blocks.length ? `<select class="sel xs blk" data-ch="schema-use-block" data-stage="${stage}" title="整份 Output Schema 换成一个共享块的引用（可以用 Ctrl+Z 撤销）"><option value="">改用共享块…</option>${blocks.map(b => `<option value="${esc(b.name)}">${esc(b.name)}</option>`).join('')}</select>` : ''}`;
  const stageLabel = T.calls === 1 ? '' : stage === 'c1' ? '（Call 1 的输出 = Call 2 的输入）' : '（最终文案）';
  const body = `${sb ? blockBannerHTML(T, cell, sb) + '<div class="mut sm">改字段名、增删字段，改的是共享的这一份：用到它的 prompt 一起变，但它们各自的 System Prompt、Validation Rules 里的字段名要自己跟上（检查会提示）。「联动」不会改共享的 Schema 里的数字，要改请直接在这里写 ⟦limit:…⟧。</div>' : ''}
    <div data-sv="${stage}">${schemaViewHTML(T, stage)}</div>
    ${enumEditorHTML(T, stage)}
    <div class="jtools"><button class="btn xs" data-act="json-toggle" data-key="${key}">${open ? '收起 JSON' : '编辑 JSON'}</button>
      ${open ? jsonVarSelect(T, stage, 'schema:' + stage) : ''}${shareBar}<span class="mut sm">数字可以换成变量，和 System Prompt、Validation 用同一个值</span></div>
    ${open ? jsonEd(`data-in="schema-text" data-stage="${stage}"`, schemaRaw(T, stage)) : ''}`;
  return secWrap(key, 'Output Schema ' + `<small class="mut">${stageLabel}</small>`, schemaMetaHTML(T, stage) + (sb ? ' · <span class="badge blk">🔗 共享</span>' : ''), body, '');
}

function validationProblems(T) {
  const vi = validationInfo(T, ownerStage(T));
  const probs = [];
  if (vi.bad) probs.push('不是合法的 JSON：' + vi.err);
  if (vi.schemaLike) probs.push('这是一份 JSON Schema，不是校验规则 → 代码读不到任何规则');
  else {
    if (vi.unknownTop.length) probs.push('不认识的字段：' + vi.unknownTop.join('、'));
    if (vi.ignored.length) probs.push('代码不认、不会生效的键：' + vi.ignored.join('、'));
  }
  return probs;
}
const validationProblemsHTML = T => validationProblems(T).map(x => `<div class="errline warn">${ic('warn')}${esc(x)}</div>`).join('');
function validationMetaHTML(T) {
  const probs = validationProblems(T);
  const nv = tokensIn(T.validation).length;
  return probs.length ? '<span class="badt">' + probs.length + ' 个问题</span>' : String(T.validation || '').trim() ? '已设置' + (nv ? ' · ' + nv + ' 处变量' : '') : '空';
}

function validationSection(T) {
  const stage = ownerStage(T);
  const open = S.jsonOpen.has('validation');
  const body = `<div data-vv>${validationProblemsHTML(T)}</div>
    <div class="jtools"><button class="btn xs" data-act="json-toggle" data-key="validation">${open ? '收起 JSON' : '编辑 JSON'}</button>
      ${open ? jsonVarSelect(T, stage, 'validation') : ''}<span class="mut sm">字段名要和 Output Schema 一致；数字可以用变量</span></div>
    ${open ? jsonEd('data-in="valid-text"', T.validation) : ''}
    <div class="mut sm">校验代码读取的键：min/max_chars、min/max_words、target_min/max_words、exact_items、item_min/max_words、target_item_min/max_words、total_min/max_words。其它键写了也不会生效。</div>`;
  return secWrap('validation', 'Validation Rules <small class="mut">（Call 2 · 内容校验）</small>', validationMetaHTML(T), body, '');
}

/* ---------- fields & lengths (the part that links prose, Schema and Validation) ---------- */
function mentionCount(T, stage, node) {
  const re = new RegExp('(?<![\\w.])' + escRe(node.name) + '(?![\\w])', 'g');
  let n = 0;
  for (const pos of ['system', 'optim']) for (const c of T[stage][pos] || []) if (c.enabled) n += (resolveVars(c.text, T, stage).match(re) || []).length;
  return n;
}

// how Call 2's System Prompt treats one Call 1 field (shown in Call 1's field table and in Call 2's matching table)
function crossStateHTML(r) {
  switch (r.state) {
    case 'linked': return `<span class="okt">✓ 联动 ${r.toks} 处</span>`;
    case 'partial': return `<span class="okt">联动 ${r.toks} 处</span> <span class="mut">· ${r.plain.length} 处是普通文字</span>`;
    case 'plain': return `<span class="okt">✓ 提到 ${r.plain.length} 处</span> <span class="mut">普通文字</span>`;
    case 'amb': return `<span class="okt">✓ 提到 ${r.amb} 处</span>`;
    case 'via': return r.viaParent ? '<span class="mut">✓ 随上一级字段一起用</span>' : r.map && r.map.cell ? `<span class="mut">→ Call 2 · # ${esc(r.map.cell.title)}</span>` : '<span class="mut">✓ 随子字段</span>';
    case 'word': return '<span class="mut" title="名字是普通单词，没法按名字判断 Call 2 有没有用到">无法自动判断</span>';
    default: return '<span class="badt">Call 2 没用到</span>';
  }
}

function fieldsTableHTML(T, stage, A) {
  if (!A.nodes.length) return '<div class="mut">Output Schema 里没有字段，或者它不是合法的 JSON。</div>';
  const owner = stage === ownerStage(T);
  const cross = stage === 'c1' && T.calls === 2 ? crossInfo(T) : null;
  const xr = path => (cross ? cross.rows.find(r => r.node.path === path) : null);
  const rows = A.nodes.map(n => {
    const cells = !n.parent ? T[stage].system.filter(c => boundNode(c, A.nodes) === n) : [];
    let cellCol;
    if (!n.parent) {
      cellCol = cells.length
        ? cells.map(c => `<button class="lnk" data-act="cell-goto" data-id="${c.id}"># ${esc(c.title || '无标题')}</button>`).join(' ')
        : '<span class="badt">没有对应的格子</span> <button class="btn xs" data-act="field-scaffold" data-stage="' + stage + '" data-path="' + esc(n.path) + '">新建格子</button>';
    } else {
      const k = mentionCount(T, stage, n);
      cellCol = k ? `<span class="okt">✓ 文字里提到 ${k} 次</span>` : '<span class="mut">文字里没提到</span>';
    }
    let val = !n.parent && owner ? (validationHasKey(T, n.name) ? '<span class="okt">✓</span>' : '<span class="mut">—</span>') : '';
    if (cross) {
      const r = xr(n.path);
      if (r) val = crossStateHTML(r) + (r.state === 'unused' || r.state === 'word' || r.state === 'plain' ? ` <button class="btn xs" data-act="cross-ref-open" data-path="${esc(n.path)}">${r.state === 'plain' ? '联动' : '引用'}</button>` : '');
    }
    return `<div class="frow">
      <span class="fname" style="padding-left:${n.depth * 16}px"><code>${esc(n.name)}</code></span>
      <span class="ftype">${esc(nodeTypeLabel(n))}</span>
      <span class="freq"><input type="checkbox" data-ch="field-req" data-stage="${stage}" data-path="${esc(n.path)}" ${n.required ? 'checked' : ''} aria-label="必填"></span>
      <span class="fcell">${cellCol}</span>
      <span class="fval">${val}</span>
      <span class="fact"><button class="ib" data-act="field-rename" data-stage="${stage}" data-path="${esc(n.path)}" title="改名（Schema、校验、文字里的变量一起改）" aria-label="改名">${ic('pencil')}</button><button class="ib danger" data-act="field-del" data-stage="${stage}" data-path="${esc(n.path)}" title="删除这个字段" aria-label="删除">${ic('trash')}</button></span>
    </div>`;
  }).join('');
  return `<div class="ftable${cross ? ' xc' : ''}"><div class="frow head"><span>字段</span><span>类型</span><span>必填</span><span>System Prompt 里讲它的格子</span><span>${cross ? 'Call 2 用到了吗' : owner ? '校验' : ''}</span><span></span></div>${rows}</div>`;
}

function limitsTableHTML(T, stage, A) {
  if (!A.groups.length) return '<div class="mut">没有从 System Prompt 文字、Output Schema 或 Validation Rules 里识别到长度 / 条数。</div>';
  const place = (g, w) => {
    const parts = [];
    if (g.tok[w]) parts.push(`<span class="okt" title="这里用的是变量">✓ ${g.tok[w]} 处变量</span>`);
    const lit = g[w];
    if (lit) {
      const txt = limitRange(lit);
      const unsup = w === 'v' && lit.occ.some(o => !o.sup);
      parts.push(unsup ? `<span class="ign" title="校验代码不读这个键，写了也不会生效">${esc(txt)} <small>不生效</small></span>` : `<span class="${g.mismatch ? 'cf' : ''}">${esc(txt)}</span>${g.L ? ' <small class="mut">写死</small>' : ''}`);
    }
    return parts.length ? parts.join(' ') : '<span class="mut">—</span>';
  };
  const STATUS = { linked: ['ok', '已联动'], partial: ['warn', '部分联动'], candidate: ['', '可联动'], single: ['', '仅一处'], broken: ['bad', '变量没定义'] };
  const rows = A.groups.map(g => {
    const st = STATUS[g.status];
    const num = b => `<input class="num" type="number" data-in="limit-num" data-stage="${stage}" data-key="${esc(g.key)}" data-b="${b}" value="${g.L && g.L[b] != null ? g.L[b] : ''}">`;
    const val = g.L ? (g.metric === 'items' && g.L.min === g.L.max ? num('val') : `${num('min')}<span class="mut"> – </span>${num('max')}`) : '<span class="mut">—</span>';
    const act = g.L
      ? `<button class="ib" data-act="limit-unlink" data-stage="${stage}" data-key="${esc(g.key)}" title="展开成普通数字（取消联动）" aria-label="取消联动">${ic('unlink')}</button>${g.status === 'partial' ? `<button class="btn xs" data-act="link-open" data-stage="${stage}" data-key="${esc(g.key)}">补齐</button>` : ''}`
      : g.status === 'broken' ? '' : `<button class="btn xs" data-act="link-open" data-stage="${stage}" data-key="${esc(g.key)}">联动</button>`;
    return `<tr class="${g.mismatch && g.status !== 'linked' ? 'mm' : ''}">
      <td class="mcol"><code>${esc(g.field)}</code><div class="mlab">${esc(M_LABEL[g.metric] || g.metric)}</div><div class="stline">${st[0] ? `<span class="badge ${st[0]}">${st[1]}</span>` : `<span class="mut">${st[1]}</span>`}${g.mismatch && g.status !== 'linked' ? ' <span class="badge warn">对不上</span>' : ''}</div></td>
      <td class="nw">${val}</td><td>${place(g, 'p')}</td><td>${place(g, 's')}</td><td>${place(g, 'v')}</td><td class="nw">${act}</td></tr>`;
  }).join('');
  return `<div class="tablewrap"><table class="lt"><thead><tr><th>指标</th><th>值（变量）</th><th>System Prompt 文字</th><th>Output Schema</th><th>Validation Rules</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

// new fields written in the prompt  ->  Output Schema (and the other way round)
function syncPanelHTML(T, stage) {
  const fs = fsFor(T, stage);
  const rows = [];
  const names = list => Array.from(new Set(list.map(x => x.name)));
  const byCell = new Map();
  for (const a of fs.sync.adds) { if (!byCell.has(a.cell)) byCell.set(a.cell, { add: [], fill: [] }); byCell.get(a.cell).add.push(a); }
  for (const a of fs.sync.fills) { if (!byCell.has(a.cell)) byCell.set(a.cell, { add: [], fill: [] }); byCell.get(a.cell).fill.push(a); }
  for (const [cell, g] of byCell) {
    if (g.add.length) rows.push(`<div class="cp add">${ic('plus')}<div>「# ${esc(cell.title)}」的清单里有 <b>${names(g.add).map(esc).join('、')}</b>，Output Schema 里没有</div><button class="btn xs primary" data-act="sync-fields" data-stage="${stage}" data-id="${cell.id}">补进 Output Schema</button></div>`);
    if (g.fill.length) rows.push(`<div class="cp fill">${ic('list')}<div>Output Schema 里有 <b>${names(g.fill).map(esc).join('、')}</b>，「# ${esc(cell.title)}」的清单里没写</div><button class="btn xs" data-act="sync-fields" data-stage="${stage}" data-id="${cell.id}">补进清单</button></div>`);
  }
  for (const p of fs.props) rows.push(`<div class="cp add">${ic('plus')}<div>「# ${esc(p.cell.title)}」像是在新增字段 <b>${esc(p.name)}</b>（${p.children.map(esc).join('、')}）</div><button class="btn xs primary" data-act="prop-apply" data-stage="${stage}" data-id="${p.cell.id}">新增字段 ${esc(p.name)}</button></div>`);
  return `<div class="syncp"><label class="chk"><input type="checkbox" data-ch="auto-field" ${S.autoField ? 'checked' : ''}>自动补全：在 System Prompt 的字段清单里新写一个名字，离开这一格时自动加进 Output Schema（可撤销）</label>
    ${rows.length ? `<div class="cprop open">${rows.join('')}</div>` : '<div class="mut sm">System Prompt 里的字段清单和 Output Schema 现在是对得上的。</div>'}</div>`;
}

// Call 1's output fields <-> what Call 2's System Prompt uses
function crossSectionHTML(T) {
  const ci = crossInfo(T);
  if (!ci) return '';
  const rows = ci.rows.map(r => {
    const act = r.state === 'plain' || r.state === 'partial' ? `<button class="btn xs" data-act="cross-link" data-path="${esc(r.node.path)}">联动</button>`
      : r.state === 'unused' || r.state === 'word' ? `<button class="btn xs" data-act="cross-ref-open" data-path="${esc(r.node.path)}">让 Call 2 引用…</button>` : '';
    return `<div class="xrow ${r.state}"><span class="xn" style="padding-left:${r.node.depth * 16}px"><code>${esc(r.node.name)}</code></span><span class="xst">${crossStateHTML(r)}</span><span class="xa">${act}</span></div>`;
  }).join('');
  const dang = ci.dangling.map(d => `<div class="cp warn">${ic('warn')}<div>Call 2 提到了 <code>${esc(d.name)}</code>，Call 1 的输出里没有这个字段（在「# ${esc(d.cell.title)}」）</div><button class="btn xs" data-act="cross-newfield" data-name="${esc(d.name)}">在 Call 1 里新增</button><button class="btn xs" data-act="cell-goto" data-id="${d.cell.id}">定位</button></div>`).join('');
  return `<div class="ct-h">Call 1 的输出 → Call 2 的 System Prompt <small>Call 2 只靠 Call 1 的输出拿内容：这里看哪些字段被用到、哪些被漏掉</small></div>
    <div class="xtable">${rows}</div>
    ${dang ? `<div class="cprop open">${dang}</div>` : ''}
    <div class="ct-bar">${ci.nPlain ? `<button class="btn sm primary" data-act="cross-link">${ic('link')}把 Call 2 里直接写的 ${ci.nPlain} 处字段名换成引用（⟦in:…⟧）</button>` : ''}
      ${ci.unused.length ? `<button class="btn sm" data-act="cross-ref-open">${ic('plus')}让 Call 2 引用没用到的 ${ci.unused.length} 个字段…</button>` : '<span class="okt">Call 1 的字段 Call 2 都用到了</span>'}
      <span class="mut sm">引用 = Call 1 里改名 / 删除这个字段，Call 2 的文字跟着变，不会悬空</span></div>`;
}

function contractMeta(T, stage, A) {
  const nLinked = A.groups.filter(g => g.status === 'linked').length;
  const nBad = A.groups.filter(g => g.mismatch && g.status !== 'linked').length;
  return `${topNodes(A.nodes).length} 个字段 · ${A.groups.length} 项长度 / 条数` + (nLinked ? ` · <span class="okt">${nLinked} 项已联动</span>` : '') + (nBad ? ` · <span class="badt">${nBad} 项对不上</span>` : '');
}

function contractSection(T, stage) {
  const A = analyzeStage(T, stage);
  const L = (T.L && T.L[stage]) || {};
  const nCand = A.groups.filter(g => g.status === 'candidate' || g.status === 'partial').length;
  const nLists = listProposals(T, stage).filter(p => !p.cell.text.includes(p.token)).length;
  const nTok = Object.keys(L).length + stageCellsAll(T, stage).reduce((n, c) => n + tokensIn(c.text).filter(t => /^(fields|enum|field):/.test(t.name)).length, 0);
  const body = `<div class="ct-intro">字段和长度要求同时写在 <b>System Prompt 的文字</b>、<b>Output Schema</b>、<b>Validation Rules</b> 里。这里把三处连起来：改一处，另外两处跟着变。</div>
    <div class="ct-h">字段 <small>在 System Prompt 里新写一个字段 → Output Schema（和校验）跟上；Output Schema 里的字段 ↔ 讲它的格子</small></div>
    ${syncPanelHTML(T, stage)}
    ${fieldsTableHTML(T, stage, A)}
    <div class="ct-bar"><button class="btn sm" data-act="field-add" data-stage="${stage}">${ic('plus')}添加字段</button><span class="mut sm">也可以在任意一格的底部点「新字段…」：这一格讲它，Schema / 校验 / Call 2 一起加</span></div>
    ${stage === 'c2' ? crossSectionHTML(T) : ''}
    <div class="ct-h">长度 / 条数 <small>用变量，在文字、Schema、校验里写同一个值</small></div>
    <div class="lim-sum">${nCand || nLists ? `<button class="btn sm primary" data-act="link-open" data-stage="${stage}">${ic('link')}联动全部可联动项（${nCand} 项数字 · ${nLists} 个清单）</button>` : '<span class="okt">没有待联动的项</span>'}
      ${nTok ? `<button class="btn sm" data-act="flatten-open" data-stage="${stage}" title="把所有变量展开成普通文字">${ic('unlink')}全部展开成文字</button>` : ''}</div>
    ${limitsTableHTML(T, stage, A)}`;
  return secWrap(stage + '.contract', '字段与长度 <small class="mut">（联动 System Prompt · Schema · 校验）</small>', contractMeta(T, stage, A), body, '');
}

function modelSection(T, stage) {
  const key = stage + '.model';
  const c = T[stage];
  const mopts = stage === 'c1' ? DATA.options.c1model : DATA.options.c2model;
  const sel = (id, val, list, extra) => `<label class="fld"><span>${id}</span><select class="sel" data-ch="model" data-stage="${stage}" data-f="${extra}">${list.map(o => `<option${o === val ? ' selected' : ''}>${esc(o)}</option>`).join('')}${list.includes(val) ? '' : `<option selected>${esc(val || '（未设置）')}</option>`}</select></label>`;
  const body = `<div class="row2">${sel(stage === 'c1' && T.calls === 2 ? 'Call 1 Model' : stage === 'c1' ? 'Model' : 'Call 2 Model', c.model, mopts, 'model')}
    ${stage === 'c1' ? sel('Photo', c.photo, DATA.options.photo, 'photo') : ''}</div>
    <div class="mut sm">最大输出 token 由模型自动决定（gpt-6-sol / gpt-6-luna / gpt-6.1-sol = 10000，gpt-5.4-mini = 5000）。${stage === 'c1' ? 'Photo = 这个 prompt 的几次尝试里还会带着产品图。' : ''}</div>`;
  return secWrap(key, T.calls === 1 ? '模型与 Photo' : stage === 'c1' ? 'Call 1 模型与 Photo' : 'Call 2 模型', c.model || '', body, '');
}

function sectionKeys(T, stage) {
  if (T.calls === 1) return ['c1.system', 'c1.optim', 'c1.user', 'c1.wl', 'c1.contract', 'c1.schema', 'validation', 'c1.model'];
  return stage === 'c1' ? ['c1.system', 'c1.optim', 'c1.user', 'c1.wl', 'c1.contract', 'c1.schema', 'c1.model'] : ['c2.system', 'c2.user', 'c2.contract', 'c2.schema', 'validation', 'c2.model'];
}

function sectionHTML(T, key) {
  switch (key) {
    case 'c1.system': return cellsSection(T, 'c1', 'system', 'System Prompt');
    case 'c1.optim': return cellsSection(T, 'c1', 'optim', 'Optimization preferences <small class="mut">（接在 System Prompt 后面）</small>');
    case 'c1.user': return cellsSection(T, 'c1', 'user', 'User Template');
    case 'c1.wl': return wlSection(T);
    case 'c1.contract': return contractSection(T, 'c1');
    case 'c1.schema': return schemaSection(T, 'c1');
    case 'c1.model': return modelSection(T, 'c1');
    case 'c2.system': return cellsSection(T, 'c2', 'system', 'System Prompt');
    case 'c2.user': return cellsSection(T, 'c2', 'user', 'User Template');
    case 'c2.contract': return contractSection(T, 'c2');
    case 'c2.schema': return schemaSection(T, 'c2');
    case 'c2.model': return modelSection(T, 'c2');
    case 'validation': return validationSection(T);
    default: return '';
  }
}

function renderMain() {
  clearFsCache();
  const T = cur();
  const el = $('#main');
  const top = el.scrollTop;
  if (S.status === 'loading') { el.innerHTML = '<div class="empty">' + ic('loader', 'spin') + ' 正在读取 Airtable 和 Supabase…</div>'; return; }
  if (S.status === 'denied') {
    el.innerHTML = `<div class="empty denied" id="denied">${ic('lock')}<div><b>Prompt Assistant 只有 admin 账号能用</b>
      <div class="mut">${S.who ? '你现在登录的是 ' + esc(S.who) + '，它不是 admin。' : '你现在登录的账号不是 admin。'}需要用的话，请找 admin 把你的角色改成 admin。</div></div>
      <a class="btn" href="/">回到首页</a></div>`;
    return;
  }
  if (S.status === 'error') { el.innerHTML = '<div class="empty err">' + ic('err') + '<div><b>没能启动</b><div class="mut">' + esc(S.fatal) + '</div></div><button class="btn primary" data-act="reload-all">重试</button></div>'; return; }
  if (!T) { el.innerHTML = '<div class="empty">' + (S.tpls.length ? '选一个模板' : '还没有 prompt。Airtable 的 Prompt Manager 里没有可导入的行 —— 点左上角「新建」从空白开始。') + '</div>'; return; }
  if (T.calls === 1) S.stage = 'c1';
  el.innerHTML = headHTML(T) + tabsHTML(T) + sectionKeys(T, S.stage).map(k => sectionHTML(T, k)).join('');
  $$('.ed textarea', el).forEach(autosize);
  el.scrollTop = top;
}

/* ---------- right panel ---------- */
function previewHTML(T) {
  const two = T.calls === 2;
  const stage = two ? (S.pvStage || S.stage) : 'c1';
  let sysHtml = '', sysText = '';
  const parts = stage === 'c1' ? [['system', T.c1.system], ['optim', T.c1.optim]] : [['system', T.c2.system]];
  parts.forEach(([pos, cells], gi) => {
    const en = cells.filter(c => c.enabled);
    if (gi > 0 && en.length && sysHtml) { sysHtml += '\n\n'; sysText += '\n\n'; }
    en.forEach(c => {
      sysHtml += `<span class="pseg" data-seg="${c.id}" data-label="${esc(c.title || '(无标题)')}">${esc((c.title ? '# ' + c.title : '') + c.headSep)}${chipify(c.text, T, 'preview', pos, stage)}</span>${esc(c.gap)}`;
    });
    sysText += asm(T, cells, stage);
  });
  let usrHtml = '';
  const userCells = T[stage].user.filter(c => c.enabled);
  userCells.forEach(c => {
    usrHtml += `<span class="pseg" data-seg="${c.id}" data-label="${esc(c.title || 'User Template')}">${esc((c.title ? '# ' + c.title : '') + c.headSep)}${chipify(c.text, T, 'preview', 'user', stage)}</span>${esc(c.gap)}`;
  });
  const usrLen = asm(T, T[stage].user, stage).length;
  const stext = schemaText(T, stage);
  const sp = tryJSON(stext);
  const sch = sp.ok ? JSON.stringify(sp.v, null, 2) : stext;
  const stageName = !two ? '单次调用' : stage === 'c1' ? 'Call 1 · SELECT' : 'Call 2 · WRITE';
  return `<div class="pv-top">
      ${two ? `<div class="seg sm"><button class="${stage === 'c1' ? 'on' : ''}" data-act="pv-stage" data-s="c1">Call 1</button><button class="${stage === 'c2' ? 'on' : ''}" data-act="pv-stage" data-s="c2">Call 2</button></div>` : '<span class="badge">单次调用</span>'}
      <span class="sp"></span>
      <label class="chk sm"><input type="checkbox" data-ch="pv-bounds" ${S.pvBounds ? 'checked' : ''}>显示格子边界</label></div>
    <div class="pv-note">模型实际收到的内容（${stageName}）。点任意一段，跳到对应的格子。</div>
    <div class="legend3"><span><span class="rv">830–1300</span>变量：和 Schema、校验共用的值</span><span><span class="chip s">{slot}</span>User Template：生成时按产品填</span><span><span class="chip w">{{…}}</span>没人填，原样发出</span><span><span class="lit">{x}</span>System Prompt 里：原样发出</span></div>
    <div class="pv-msg"><div class="pv-label">SYSTEM MESSAGE <span>${fmt(sysText.length)} 字符 · ≈ ${fmt(Math.round(sysText.length / 4))} tokens</span></div>
      <pre class="pv-pre${S.pvBounds ? ' bounds' : ''}">${sysHtml || '<span class="mut">（空）</span>'}</pre></div>
    <div class="pv-msg"><div class="pv-label">USER MESSAGE <span>${fmt(usrLen)} 字符 · 每个 {slot} 在生成时替换成这个型号的真实数据</span></div>
      <pre class="pv-pre${S.pvBounds ? ' bounds' : ''}">${usrHtml || '<span class="mut">（空）</span>'}</pre></div>
    <div class="pv-msg"><div class="pv-label">RESPONSE FORMAT <span>OpenAI json_schema</span></div><pre class="pv-pre plain">${esc(sch)}</pre></div>`;
}

const SEV_ICON = { error: 'err', warn: 'warn', info: 'info' };
function checksHTML(T) {
  const r = runChecks(T);
  const head = `<div class="ck-sum">${r.err ? `<span class="badge bad">${r.err} 个错误</span>` : ''}${r.warn ? `<span class="badge warn">${r.warn} 个警告</span>` : ''}${r.info ? `<span class="badge">${r.info} 条提示</span>` : ''}${!r.items.length ? '<span class="okt">没有问题</span>' : ''}</div>`;
  const list = r.items.map((i, n) => `<div class="lint ${i.sev}">
      <span class="lint-i">${ic(SEV_ICON[i.sev])}</span>
      <div class="lint-b"><div class="lint-t">${esc(i.title)}</div><div class="lint-d">${esc(i.detail)}</div>
        <div class="lint-a">${i.loc ? `<button class="btn xs" data-act="check-locate" data-n="${n}">定位</button>` : ''}${i.fix ? `<button class="btn xs primary" data-act="check-fix" data-n="${n}">${esc(i.fix.label)}</button>` : ''}</div></div></div>`).join('');
  const oks = r.ok.length ? `<div class="ck-ok"><div class="ck-ok-h">${ic('check')}${r.ok.length} 项通过</div>${r.ok.map(x => `<div>${esc(x)}</div>`).join('')}</div>` : '';
  return head + list + oks;
}

function diffRender(ops) {
  const keep = new Array(ops.length).fill(false);
  ops.forEach((o, i) => { if (o.t !== ' ') for (let k = Math.max(0, i - 2); k <= Math.min(ops.length - 1, i + 2); k++) keep[k] = true; });
  let html = '', skipped = 0;
  const flush = () => { if (skipped) { html += `<div class="dl skip">⋯ ${skipped} 行未改动</div>`; skipped = 0; } };
  ops.forEach((o, i) => {
    if (!keep[i]) { skipped++; return; }
    flush();
    html += `<div class="dl ${o.t === '+' ? 'add' : o.t === '-' ? 'del' : ''}"><span class="gut">${o.t === ' ' ? '' : o.t}</span><span class="dtx">${esc(o.s) || '&nbsp;'}</span></div>`;
  });
  flush();
  return html;
}
function diffBlock(label, a, b, tag) {
  const ops = diffLines(normField(label, a), normField(label, b));
  const st = diffStat(ops);
  return `<div class="dblock"><div class="dh"><b>${esc(label)}</b><span class="add">+${st.add}</span><span class="del">−${st.del}</span>${tag ? `<span class="badge">${esc(tag)}</span>` : ''}</div><div class="diff">${diffRender(ops)}</div></div>`;
}

function diffHTML(T) {
  const base = T.forkedFrom ? byId(T.forkedFrom) : null;
  const vs = S.diffVs === 'prod' && base ? 'prod' : 'airtable';
  const mine = toAirtable(T);
  let h = `<div class="pv-top"><div class="seg sm"><button class="${vs === 'airtable' ? 'on' : ''}" data-act="diff-vs" data-v="airtable">对比 Airtable 现状</button>${base ? `<button class="${vs === 'prod' ? 'on' : ''}" data-act="diff-vs" data-v="prod">对比生产模板</button>` : ''}</div></div>`;
  if (vs === 'prod') {
    const keys = changedKeys(mine, toAirtable(base)).filter(k => k !== 'Prompt Name' && k !== 'Marketplace');
    h += `<div class="pv-note">「${esc(T.name)}」和它派生自的「${esc(base.name)}」（生产）相比，改了 ${keys.length} 个字段。左边是生产，右边是这个测试。</div>`;
    h += keys.length ? keys.map(k => diffBlock(k, toAirtable(base)[k], mine[k])).join('') : '<div class="empty-s">和生产模板完全一致。</div>';
    return h;
  }
  const snap = S.at[T.id];
  if (!snap) {
    const filled = AT_FIELDS.filter(k => String(mine[k]).trim());
    return h + `<div class="pv-note">Airtable 的 Prompt Manager 里还没有这一行。推送会新建一行（Prompt Code 由 Airtable 自动分配），写入 ${filled.length} 个字段：</div>
      <div class="newrow">${filled.map(k => `<span class="badge">${esc(k)}</span>`).join('')}</div>`;
  }
  const drift = T.last ? changedKeys(snap, T.last) : [];
  if (drift.length) {
    h += `<div class="drift"><div class="drift-h">${ic('warn')}Airtable 里有你没拉回的改动（${drift.map(esc).join('、')}）</div>
      <div class="mut sm">上次推送 / 导入之后，有人直接在 Airtable 里改过。推送会把它覆盖掉；你也可以先把它拉回成格子。</div>
      ${drift.map(k => diffBlock(k, T.last[k], snap[k], '别人改的')).join('')}
      <div class="drift-a"><button class="btn sm" data-act="diff-pull">${ic('download')}拉回 Airtable 的版本（放弃我没推送的改动）</button><button class="btn sm ghost" data-act="diff-keep">保留我的，下次推送覆盖</button></div></div>`;
  }
  const keys = changedKeys(mine, snap);
  h += `<div class="pv-note">我这边 vs Airtable 现状：${keys.length ? keys.length + ' 个字段有改动，左边是 Airtable 现状，右边是推送后的样子。' : '没有未推送的改动。'}</div>`;
  h += keys.map(k => diffBlock(k, snap[k], mine[k])).join('');
  if (!keys.length) h += '<div class="empty-s">没有改动。试着改一格，再回来看。</div>';
  return h;
}

function renderSide() {
  const T = cur();
  const el = $('#side');
  if (!T) { el.innerHTML = ''; return; }
  const r = runChecks(T);
  const dn = S.at[T.id] ? changedKeys(toAirtable(T), S.at[T.id]).length : 0;
  const tab = (t, l, n, cls) => `<button class="stab${S.side === t ? ' on' : ''}" data-act="side-tab" data-t="${t}">${l}${n ? ` <span class="pill ${cls || ''}">${n}</span>` : ''}</button>`;
  const body = S.side === 'checks' ? checksHTML(T) : S.side === 'diff' ? diffHTML(T) : previewHTML(T);
  const keep = $('#side-body') ? $('#side-body').scrollTop : 0;
  el.innerHTML = `<div class="stabs">${tab('preview', '预览')}${tab('checks', '检查', r.err + r.warn, r.err ? 'bad' : 'warn')}${tab('diff', '对比', dn)}</div><div class="side-body" id="side-body">${body}</div>`;
  $('#side-body').scrollTop = keep;
}

/* ---------- soft refresh while typing (keeps the textarea focused) ---------- */
let _soft = null;
function renderSideSoft() {
  clearTimeout(_soft);
  _soft = setTimeout(() => {
    const T = cur();
    if (!T) return;
    renderSide();
    renderRail();
    const st = status(T);
    const chip = $('#st-chip');
    if (chip) { chip.className = 'stchip ' + st.k; chip.innerHTML = `<i class="dot ${st.k}"></i>${st.label}`; }
    const n = S.at[T.id] ? changedKeys(toAirtable(T), S.at[T.id]).length : 0;
    const pn = $('#push-n');
    if (pn) { pn.hidden = !n; pn.textContent = n; }
    $$('[data-cnt]').forEach(el => {
      for (const stg of ['c1', 'c2']) for (const pos of ['system', 'optim', 'user']) {
        const c = (T[stg][pos] || []).find(x => x.id === el.dataset.cnt);
        if (c) el.textContent = fmt(resolveVars(c.text, T, stg).length) + ' 字符';
      }
    });
    $$('[data-meta]').forEach(el => {
      const m = el.dataset.meta.match(/^(c[12])\.(system|optim|user)$/);
      if (m) el.textContent = cellMeta(T, m[1], m[2]);
    });
    sbTouch();
  }, 90);
}

/* ---------- navigation helpers ---------- */
function flashEl(el) {
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1600);
}
function locate(loc) {
  const T = cur();
  if (!loc || !T) return;
  if (loc.scope) { openModal({ type: 'scope', tid: T.id, sel: T.scopes.slice(), q: '' }); return; }
  if (loc.stage && T.calls === 2) S.stage = loc.stage;
  let target = null;
  if (loc.cell) { S.open.add(loc.cell); target = '[data-cell="' + loc.cell + '"]'; }
  else {
    const key = loc.section === 'validation' ? 'validation' : (loc.stage || 'c1') + '.' + (loc.section || loc.pos);
    S.closed.delete(key);
    target = '[data-sec="' + key + '"]';
  }
  renderMain();
  flashEl($(target));
}

let _toast = null;
function toast(msg, undo) {
  const el = $('#toast');
  el.innerHTML = esc(msg) + (undo ? ' <button class="tbtn" data-act="undo">撤销</button>' : '');
  el.classList.add('show');
  el.classList.toggle('act', !!undo);
  clearTimeout(_toast);
  _toast = setTimeout(() => el.classList.remove('show'), undo ? 7000 : 2600 + Math.min(msg.length * 25, 3000));
}

function syncChrome() {
  document.documentElement.dataset.theme = S.theme;
  $$('.themeseg button').forEach(b => b.classList.toggle('on', b.dataset.t === S.theme));
  $('#rail').classList.toggle('open', S.railOpen);
  $('#scrim').classList.toggle('show', S.railOpen);
  $('.app').classList.toggle('denied', S.status === 'denied');
  $('#guidelink').hidden = S.status === 'denied';   // the guide is for admins too
}

function renderAll() {
  if (S.status === 'denied') {   // nothing to show but the notice: no list, no panels, no tour
    $('#rail').innerHTML = ''; $('#side').innerHTML = '';
    renderMain();
    syncChrome();
    return;
  }
  renderRail();
  renderMain();
  renderSide();
  renderModal();
  syncChrome();
  sbTouch();
}
