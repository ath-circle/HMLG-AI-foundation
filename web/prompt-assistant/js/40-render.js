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
      if (mode === 'preview') out += val == null ? '<span class="chip w" title="' + tr('这个变量没有定义', 'This variable is not defined') + '">' + esc(m[1]) + '</span>' : isBlk ? '<span class="rv blk" title="' + tr('共享块 ', 'Shared block ') + esc(name) + '">' + esc(val) + '</span>' : '<span class="rv" title="' + tr('变量 ', 'Variable ') + esc(name) + '">' + esc(val) + '</span>';
      else if (val == null) out += '<span class="chip w" title="' + (isBlk ? tr('找不到这个共享块，或这个 prompt 不在它的范围里', 'This shared block was not found, or this prompt is outside its scope') : tr('这个变量没有定义', 'This variable is not defined')) + '">' + esc(m[1]) + '</span>';
      else if (isBlk) out += '<span class="chip b" title="' + tr('共享块（' + esc(val.split('\n').length) + ' 行）：改它会同时改到所有用它的 prompt', 'Shared block (' + esc(val.split('\n').length) + ' lines): editing it changes every prompt that uses it') + '">' + esc(name) + '</span>';
      else if (name.startsWith('limit:')) out += '<span class="chip v" title="' + tr('变量 ', 'Variable ') + esc(name) + '">' + esc(val) + '</span>';
      else if (name.startsWith('in:')) out += '<span class="chip v" title="' + tr('Call 1 输出的字段名（引用）：', 'Field name from Call 1\'s output (reference): ') + esc(name.slice(3)) + '">←' + esc(val) + '</span>';
      else out += '<span class="chip v" title="' + tr('变量 ', 'Variable ') + esc(name) + tr('（' + esc(val.split('\n').length) + ' 行）', ' (' + esc(val.split('\n').length) + ' lines)') + '">@' + esc(name.replace(/^(fields|enum|field):/, '$1·')) + '</span>';
    } else if (m[3]) out += '<span class="chip w" title="' + tr('没有任何程序会填它', 'Nothing fills this in') + '">' + esc(m[3]) + '</span>';
    else if (pos === 'user') out += '<span class="chip s" title="' + tr('生成时替换成这个型号的真实数据', 'Replaced with this product\'s real data when listings are generated') + '">' + esc(m[4]) + '</span>';
    else out += '<span class="lit" title="' + tr('System Prompt 不会替换花括号：模型看到的就是字面的 ', 'A System Prompt does not fill in curly braces: the model sees a literal ') + esc(m[4]) + '">' + esc(m[4]) + '</span>';
    last = m.index + m[0].length;
  }
  return out + esc(t.slice(last));
}

function autosize(ta) { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 2 + 'px'; }

/* ---------- left rail ---------- */
function railItem(T) {
  const st = status(T);
  const test = !isProd(T.marketplace);
  const from = T.forkedFrom && byId(T.forkedFrom) ? '<span class="mut">' + tr('↳ 派生自 ', '↳ forked from ') + esc(byId(T.forkedFrom).name) + '</span>' : '';
  return `<button class="ritem${T.id === S.sel ? ' on' : ''}${test ? ' nested' : ''}" data-act="pick" data-id="${T.id}">
    <div class="r1"><span class="rname">${esc(T.name)}</span><span class="rcode">${T.code ? '#' + T.code : tr('新', 'new')}</span></div>
    <div class="r2"><span class="badge ${test ? 'test' : 'prod'}">${test ? tr('测试', 'Test') : tr('生产', 'Prod')}</span><span class="badge">${T.calls === 2 ? '2 calls' : '1 call'}</span><span class="badge">${esc(scopeText(T))}</span></div>
    <div class="r3"><i class="dot ${st.dot || st.k}"></i>${st.label}${from ? ' ' + from : ''}</div>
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
  return groups || '<div class="empty-s">' + tr('没有符合条件的模板。', 'No prompts match.') + '</div>';
}

// one line for the field manager's button in the rail: what the open prompt has
function fieldManagerSummary() {
  const T = cur();
  if (!T) return tr('改名 · 删除 · 加字段 · 改可选值', 'Rename · delete · add fields · edit allowed values');
  const nodes = ['c1'].concat(T.calls === 2 ? ['c2'] : []).flatMap(st => nodesOf(T, st));
  return nodes.length + tr(' 个字段 · ', ' ' + plural(nodes.length, 'field', 'fields') + ' · ') + nodes.filter(n => n.enum).length + tr(' 个有可选值 · 改名 / 删除 / 加字段 / 改可选值', ' with allowed values · rename / delete / add / edit values');
}
function renderRail() {
  const f = S.rail;
  const bases = railBases();
  const groups = railListHTML();
  const seg = (k, opts) => `<div class="seg sm">${opts.map(([v, l]) => `<button class="${f[k] === v ? 'on' : ''}" data-act="rail-f" data-k="${k}" data-v="${v}">${l}</button>`).join('')}</div>`;
  $('#rail').innerHTML = `
    <div class="rail-top">
      <div class="rail-hd"><h2>${tr('Prompt 模板', 'Prompts')}</h2><span class="count">${S.tpls.length}</span><span class="sp"></span>
        <button class="btn sm primary" data-act="new-open">${ic('plus')}${tr('新建', 'New')}</button></div>
      <div class="searchbox">${ic('search')}<input class="inp" placeholder="${tr('搜索名称 / marketplace / Prompt Code', 'Search name / marketplace / Prompt Code')}" data-in="rail-q" value="${esc(f.q)}"></div>
      <div class="rail-f">
        <div class="chiprow"><button class="fchip${!f.mp ? ' on' : ''}" data-act="rail-f" data-k="mp" data-v="">${tr('全部', 'All')}</button>${bases.map(b => `<button class="fchip${f.mp === b ? ' on' : ''}" data-act="rail-f" data-k="mp" data-v="${esc(b)}">${esc(b)}</button>`).join('')}</div>
        <div class="frow"><span class="fl">${tr('环境', 'Env')}</span>${seg('env', [['', tr('全部', 'All')], ['prod', tr('生产', 'Prod')], ['test', tr('测试', 'Test')]])}<span class="fl">${tr('调用', 'Calls')}</span>${seg('calls', [['', tr('全部', 'All')], ['1', '1'], ['2', '2']])}</div>
      </div>
    </div>
    <div class="rail-list">${groups}</div>
    <div class="rail-lib"><button class="libbtn fm" data-act="fields-open">${ic('list')}<span><b>${tr('字段管理', 'Field manager')}</b><small>${fieldManagerSummary()}</small></span></button><button class="libbtn" data-act="lib-open">${ic('link')}<span><b>${tr('共享库', 'Shared library')}</b><small>${tr(S.blocks.length + ' 个共享块 · ' + S.groups.length + ' 个分组 · 一处改，所有用到的 prompt 一起变', S.blocks.length + ' ' + plural(S.blocks.length, 'block', 'blocks') + ' · ' + S.groups.length + ' ' + plural(S.groups.length, 'group', 'groups') + ' · edit once, every prompt using it changes')}</small></span></button></div>
    <div class="rail-ft"><button class="btn sm" data-act="refresh-at" title="${tr('重新读一遍 Airtable：别人在 Airtable 里改的、新加的行都会出现', 'Read Airtable again: rows others changed or added in Airtable will show up')}">${ic('refresh')}${tr('刷新 Airtable', 'Refresh Airtable')}</button><button class="btn sm" data-act="pullat-open" title="${tr('重新读 Airtable，把和这里内容不一样的 prompt 一次拉回来（先给你看清单）', 'Read Airtable again and pull in every prompt that differs from what is here (you see the list first)')}">${ic('download')}${tr('从 Airtable 拉取', 'Pull from Airtable')}</button><button class="btn sm" data-act="pushall-open" title="${tr('把有未推送改动的 prompt 一次推到它们的行（先给你看清单；默认不 Publish，可以勾选一并 Publish）', 'Push every prompt with unpushed changes to its row (you see the list first; nothing is published unless you tick Publish)')}">${ic('upload')}${tr('批量推送', 'Bulk push')}</button><button class="btn sm" data-act="cleanup-open" title="${tr('列出所有测试 prompt，一次删掉不要的（有线上版本的会先自动停用）', 'List every test prompt and delete the ones you do not need in one go (a live version is retired first, automatically)')}">${ic('trash')}${tr('清理测试', 'Clean up tests')}</button><div class="rail-meta mut sm"><span title="${tr('这些 prompt 行存放的地方（管理员可以切换）', 'Where these prompt rows are kept (an admin can switch it)')}">${ROW_SOURCE === 'supabase' ? 'Supabase' : 'Airtable'}</span><span id="at-stamp">${S.atStamp ? tr('读取于 ', 'Read at ') + esc(S.atStamp) : ''}</span></div></div>`;
}

/* ---------- editor: header ---------- */
function headHTML(T) {
  const st = status(T);
  const test = !isProd(T.marketplace);
  const nChanged = S.at[T.id] ? changedKeys(toAirtable(T), S.at[T.id]).length : 0;
  const acts = [];
  if (!test) acts.push(`<button class="btn" data-act="fork-open">${ic('branch')}${tr('Fork 成测试', 'Fork as test')}</button>`);
  if (test && T.forkedFrom && byId(T.forkedFrom)) acts.push(`<button class="btn" data-act="promote-open">${ic('merge')}${tr('合回生产', 'Merge back to production')}</button>`);
  acts.push(`<button class="btn primary" data-act="push-open">${ic('upload')}${tr('推到 Airtable', 'Push to Airtable')}${nChanged ? ` <span class="pill" id="push-n">${nChanged}</span>` : '<span class="pill" id="push-n" hidden></span>'}</button>`);
  return `<div class="mhead">
    <div class="mh1">
      <button class="ib railbtn" data-act="rail-toggle" aria-label="${tr('模板列表', 'Prompt list')}">${ic('menu')}</button>
      <input class="name-inp" data-in="name" value="${esc(T.name)}" spellcheck="false" aria-label="Prompt Name">
      <span class="mcode">${T.code ? 'Prompt Code #' + T.code : tr('新建 · 推送后分配 Prompt Code', 'New · gets a Prompt Code after the first push')}</span>
      <span class="sp"></span>
      <span class="stchip ${st.dot || st.k}" id="st-chip"><i class="dot ${st.dot || st.k}"></i>${st.label}</span>${sbChipHTML(T)}
    </div>
    <div class="mh2">
      <div class="facets">
        <span class="fc"><b>Marketplace</b>${esc(T.base)}</span>
        <span class="fc"><b>${tr('环境', 'Env')}</b><span class="badge ${test ? 'test' : 'prod'}">${test ? tr('测试', 'Test') : tr('生产', 'Prod')}</span></span>
        <button class="fc fcb" data-act="scope-open" title="${tr('点击选择 Scope', 'Click to choose the Scope')}"><b>Scope</b>${esc(scopeText(T))}${ic('chev')}</button>
        <span class="fc"><b>${tr('调用', 'Calls')}</b><span class="seg sm"><button class="${T.calls === 1 ? 'on' : ''}" data-act="calls" data-n="1">1 call</button><button class="${T.calls === 2 ? 'on' : ''}" data-act="calls" data-n="2">2 calls</button></span></span>
        ${test ? `<span class="fc" title="${tr('写进 Airtable 的 Marketplace 字段的值', 'The value written into the Marketplace field in Airtable')}"><b>Airtable</b><code>${esc(T.marketplace)}</code></span>` : ''}
      </div>
      <div class="acts">${acts.join('')}<button class="btn ghost dangert" data-act="del-open" title="${tr('先停用（retire scope），再确认两次，才会删除', 'Retire the scope first, then confirm twice, before anything is deleted')}">${ic('trash')}${tr('删除…', 'Delete…')}</button></div>
    </div>
    ${T.orphan ? `<div class="demo-note warn">${ic('warn')}${tr('Airtable 的 Prompt Manager 里已经没有这一行了（可能被人删掉）。再「推到 Airtable」会新建一行，Prompt Code 会换成新的。', 'This row is no longer in the Airtable Prompt Manager (someone may have deleted it). Pushing again creates a new row with a new Prompt Code.')}<span class="sp"></span><button class="btn xs" data-act="del-open">${tr('不要了，删掉这个 prompt…', 'Not needed — delete this prompt…')}</button></div>` : ''}
    ${T.unsplit ? `<div class="demo-note">${ic('info')}${tr('这个 prompt 里有 ' + T.unsplit + ' 个字段没法按「# 标题」拆成格子而不改动原文，已经整段放进了一格（推送出去的内容和 Airtable 里的一字不差）。', T.unsplit + ' ' + plural(T.unsplit, 'field', 'fields') + ' of this prompt could not be split into cells at its “# heading” lines without changing the text, so each is kept whole in one cell (what is pushed is identical to Airtable, character for character).')}</div>` : ''}
    ${T.retired ? `<div class="demo-note warn">${ic('lock')}${tr('这一行在 Airtable 里是「停用」状态（Scope 指向 REMOVE 行）。它现在不会生效；重新选一个 Scope 才会启用。', 'This row is retired in Airtable (its Scope points at the REMOVE row). It has no effect now; choose a Scope again to bring it back.')}<span class="sp"></span><button class="btn xs" data-act="del-open">${tr('删除这个 prompt…', 'Delete this prompt…')}</button></div>` : ''}
  </div>`;
}

function tabsHTML(T) {
  if (T.calls === 1) {
    return `<div class="tabs"><button class="tab on" data-act="stage" data-s="c1">${tr('单次调用', 'Single call')} <small>1 call</small></button>
      <span class="tabnote">${tr('Call 1 的字段就是整个 prompt；Call 2 的 Validation Rules 仍然生效', 'Call 1\'s fields are the whole prompt; Call 2\'s Validation Rules still apply')}</span></div>`;
  }
  return `<div class="tabs">
    <button class="tab${S.stage === 'c1' ? ' on' : ''}" data-act="stage" data-s="c1">${tr('Call 1 · 规划内容', 'Call 1 · plan the content')} <small>SELECT</small></button>
    <button class="tab${S.stage === 'c2' ? ' on' : ''}" data-act="stage" data-s="c2">${tr('Call 2 · 写文案', 'Call 2 · write the copy')} <small>WRITE</small></button></div>`;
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
  return `${cells.filter(c => c.enabled).length}/${cells.length} ${tr('格', 'cells')} · ${fmt(asm(T, cells, stage).length)} ${tr('字符', 'characters')}`;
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
      chips.push(`<span class="chip ${v == null ? 'w' : 'b'}" title="${tr('共享块', 'Shared block')}">${esc(t.name)}</span>${b ? `<span class="mut">${v == null ? tr('这个 prompt 不在它的范围里', 'this prompt is outside its scope') : tr(usedTemplates(blockUsers(b)).length + ' 个 prompt 共用', 'shared by ' + usedTemplates(blockUsers(b)).length + ' ' + plural(usedTemplates(blockUsers(b)).length, 'prompt', 'prompts'))}</span><button class="lnk" data-act="lib-open" data-bid="${b.id}">${tr('编辑共享内容', 'Edit the shared text')}</button><button class="lnk" data-act="cell-expand" data-id="${c.id}" data-name="${esc(t.name)}">${tr('展开成本地文字', 'Turn into local text')}</button>` : '<span class="mut">' + tr('找不到', 'not found') + '</span>'}`);
      continue;
    }
    const short = v == null ? tr('未定义', 'undefined') : v.includes('\n') ? v.split('\n').length + tr(' 行', ' lines') : v;
    chips.push(`<span class="chip ${v == null ? 'w' : 'v'}" title="${esc(t.name)}">${esc(t.name.replace(/^limit:/, ''))} = ${esc(short)}</span>`);
  }
  return chips.length ? `<div class="varsline"><span class="mut">${tr('本格用到的变量：', 'Variables in this cell: ')}</span>${chips.join('')}</div>` : '';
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
    rows.push(`<div class="cp add">${ic('plus')}<div>${tr('清单里写了 ', 'The list has ')}<b>${names.map(esc).join(tr('、', ', '))}</b>${tr('，Output Schema 里还没有。', ', which the Output Schema does not have yet.')}${S.autoField ? tr('离开这一格时会<b>自动补进去</b>（可撤销）。', ' When you leave this cell they are <b>added automatically</b> (undoable).') : ''}</div><button class="btn xs primary" data-act="sync-fields" data-stage="${stage}" data-id="${c.id}">${tr('补进 Output Schema', 'Add to the Output Schema')}</button></div>`);
  }
  if (fills.length) {
    const names = Array.from(new Set(fills.map(a => a.name)));
    rows.push(`<div class="cp fill">${ic('list')}<div>${tr('Output Schema 里有 ', 'The Output Schema has ')}<b>${names.map(esc).join(tr('、', ', '))}</b>${tr('，这一格的清单里没写。', ', which this cell\'s list does not mention.')}</div><button class="btn xs" data-act="sync-fields" data-stage="${stage}" data-id="${c.id}">${tr('补进这一格的清单', 'Add to this cell\'s list')}</button></div>`);
  }
  for (const p of fs.props.filter(x => x.cell === c)) {
    rows.push(`<div class="cp add">${ic('plus')}<div>${tr('这一格像是在新增字段 ', 'This cell looks like it adds the field ')}<b>${esc(p.name)}</b>${tr('（' + p.children.map(esc).join('、') + '），Output Schema 里还没有。', ' (' + p.children.map(esc).join(', ') + '), which the Output Schema does not have yet.')}</div><button class="btn xs primary" data-act="prop-apply" data-stage="${stage}" data-id="${c.id}">${tr('新增字段 ', 'Add the field ')}${esc(p.name)}</button></div>`);
  }
  return rows.length ? `<div class="cprop" data-cprop="${c.id}">${rows.join('')}</div>` : `<div class="cprop" data-cprop="${c.id}" hidden></div>`;
}

function cellFooterHTML(T, stage, pos, c) {
  const parts = [];
  const sb = soleBlock(c);
  if (pos === 'system' || pos === 'optim') {
    const groups = variableOptions(T, stage);
    parts.push(`<select class="sel xs" data-ch="ins-var" data-id="${c.id}" title="${tr('把数字 / 字段清单换成跟 Schema 联动的变量', 'Replace a number / field list with a variable linked to the Schema')}"><option value="">${tr('插入变量…', 'Insert variable…')}</option>${groups.map(g => `<optgroup label="${esc(g.label)}">${g.opts.map(o => `<option value="${esc(o.v)}">${esc(o.label)}</option>`).join('')}</optgroup>`).join('')}</select>`);
  }
  if (pos === 'system') {
    const nodes = nodesOf(T, stage);
    if (nodes.length) {
      const auto = autoBind(c.title, nodes);
      parts.push(`<label class="fbind">${tr('对应字段', 'Field')} <select class="sel xs" data-ch="cell-field" data-id="${c.id}"><option value=""${c.field === '' ? ' selected' : ''}>${tr('自动：', 'Auto: ')}${auto ? esc(auto.path) : tr('无', 'none')}</option><option value="-"${c.field === '-' ? ' selected' : ''}>${tr('无（这一格不讲某个字段）', 'None (this cell is not about one field)')}</option>${nodes.map(n => `<option value="${esc(n.path)}"${c.field === n.path ? ' selected' : ''}>${'　'.repeat(n.depth)}${esc(n.name)}</option>`).join('')}</select></label>`);
    }
    parts.push(`<button class="btn xs" data-act="cell-newfield" data-id="${c.id}" title="${tr('在这一格里新增一个输出字段：Output Schema、Validation、Call 2 一起跟上', 'Add an output field from this cell: the Output Schema, Validation and Call 2 follow')}">${ic('plus')}${tr('新字段…', 'New field…')}</button>`);
  }
  if (pos === 'user') {
    const names = stage === 'c2' ? ['content_plan'] : ['existing_long_description', 'existing_features', 'additional_verified_facts', 'attributes'].concat(T.c1.facts.filter(f => !['features', 'long_description'].includes(f)));
    parts.push(`<select class="sel xs" data-ch="ins-slot" data-id="${c.id}"><option value="">${tr('插入 {slot}…', 'Insert {slot}…')}</option>${names.map(n => `<option>${esc(n)}</option>`).join('')}</select>`);
  }
  if (!sb) {
    const bl = blocksFor(T, stage, pos);
    if (bl.length) parts.push(`<select class="sel xs blk" data-ch="ins-block" data-id="${c.id}" title="${tr('在光标处插入一个共享块的引用', 'Insert a reference to a shared block at the cursor')}"><option value="">${tr('插入共享块…', 'Insert shared block…')}</option>${bl.map(b => `<option value="${esc(b.name)}">${esc(b.name)}</option>`).join('')}</select>`);
    if (!hasBlockTokens(c.text) && c.text.trim()) parts.push(`<button class="btn xs blk" data-act="cell-share" data-sp="${stage}.${pos}" data-id="${c.id}" title="${tr('把这一格放进共享库：整个 marketplace 或一个分组里的 prompt 共用同一份，改一处全部更新', 'Put this cell in the shared library: every prompt in a marketplace or group uses the same text; edit it once and all update')}">${ic('link')}${tr('设为共享块…', 'Make a shared block…')}</button>`);
    parts.push(`<button class="btn xs" data-act="copycell-open" data-sp="${stage}.${pos}" data-id="${c.id}" title="${tr('用另一个模板里的这一格替换它的内容', 'Replace this cell with the same cell from another prompt')}">${ic('download')}${tr('从其它模板替换…', 'Replace from another prompt…')}</button>`);
  }
  return `<div class="ed-f">${parts.join('')}</div>${cellVarsLine(T, stage, c)}${cellPropsHTML(T, stage, c)}`;
}

function blockBannerHTML(T, c, sb) {
  const users = blockUsers(sb);
  const tpls = usedTemplates(users);
  const names = tpls.map(t => esc(t.name)).join(tr('、', ', '));
  const probs = blockProblems(sb);
  return `<div class="blk-banner">${ic('link')}<div><div><b>${tr('共享块', 'Shared block')}</b> <code>${esc(sb.name)}</code></div>
      <div class="sm">${tr('范围：', 'Scope: ')}${esc(scopeLabel(sb))} · ${tr('被 <b>' + tpls.length + '</b> 个 prompt 使用：', 'used by <b>' + tpls.length + '</b> ' + plural(tpls.length, 'prompt', 'prompts') + ': ')}${names}${tr('。', '.')}<b>${tr('在下面改，上面这些 prompt 会一起变。', ' Edit it below and all these prompts change together.')}</b></div>
      ${probs.length ? `<div class="sm bprob">${probs.map(p => `<div>${ic('warn')}${esc(p.text)}</div>`).join('')}</div>` : ''}</div>
    <div class="bb-a"><button class="btn xs" data-act="cell-detach" data-id="${c.id}" title="${tr('这一格变回本地文字，之后改它不再影响别的 prompt', 'This cell becomes local text again; editing it no longer affects other prompts')}">${tr('断开成本地副本', 'Detach into a local copy')}</button><button class="btn xs" data-act="lib-open" data-bid="${sb.id}">${tr('共享库', 'Shared library')}</button></div></div>`;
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
  if (sb) badges.push(`<span class="badge blk" title="${esc(sb.name)}${tr('：', ': ')}${esc(scopeLabel(sb))}">🔗 ${tr('共享 · ' + usedTemplates(blockUsers(sb)).length + ' 个 prompt', 'Shared · ' + usedTemplates(blockUsers(sb)).length + ' ' + plural(usedTemplates(blockUsers(sb)).length, 'prompt', 'prompts'))}</span>`);
  else if (inlineBlk) badges.push('<span class="badge blk" title="' + tr('这一格里引用了共享块', 'This cell references a shared block') + '">🔗 ' + tr('含共享块', 'Has shared block') + '</span>');
  if (bound) badges.push(`<span class="badge fld" title="${tr('这一格讲的是输出字段「' + esc(bound.path) + '」', 'This cell is about the output field “' + esc(bound.path) + '”')}">⇢ ${esc(bound.path)}</span>`);
  if (peers.length) badges.push(`<span class="badge shared" title="${tr('其它 marketplace 的生产模板里有同样的一格：', 'The production prompts of other marketplaces have the same cell: ')}${esc(peers.map(p => p.U.name).join(tr('、', ', ')))}">${tr('共用 · ', 'Common · ')}${peers.length}</span>`);
  if (fl.dbl) badges.push('<span class="badge warn" title="' + tr('含 {{…}}：没有任何程序会填它', 'Has {{…}}: nothing fills it in') + '">{{ }}</span>');
  if (fl.lit) badges.push('<span class="badge lit" title="' + tr('含 {…}：System Prompt 不替换花括号，原样发出', 'Has {…}: a System Prompt does not fill in curly braces; it goes out as it is') + '">{ } ' + tr('原样', 'as is') + '</span>');
  if (fl.unk) badges.push('<span class="badge bad" title="' + tr('含没有定义的变量', 'Has a variable that is not defined') + '">' + tr('变量未定义', 'Variable undefined') + '</span>');
  let h = `<div class="cell${open ? ' open' : ''}${c.enabled ? '' : ' off'}${sb ? ' isblk' : ''}" data-cell="${c.id}" data-sp="${stage}.${pos}">
    <div class="cell-h">
      <span class="grip" draggable="true" data-drag="${c.id}" title="${tr('拖动排序', 'Drag to reorder')}">${ic('grip')}</span>
      <button class="ib caret${open ? ' down' : ''}" data-act="cell-toggle" data-id="${c.id}" aria-label="${tr('展开 / 收起', 'Expand / collapse')}">${ic('chev')}</button>
      <span class="hash">#</span><input class="ttl" data-in="cell-title" data-id="${c.id}" value="${esc(c.title)}" placeholder="${tr('（无标题）', '(untitled)')}" spellcheck="false">
      ${badges.join('')}<span class="sp"></span>
      <span class="cnt" data-cnt="${c.id}">${fmt(len)} ${tr('字符', 'characters')}</span>
      <label class="tog" title="${c.enabled ? tr('启用中：会进入推送内容', 'On: included in the push') : tr('已停用：不会进入推送内容', 'Off: left out of the push')}"><input type="checkbox" data-ch="cell-enable" data-id="${c.id}" ${c.enabled ? 'checked' : ''}><i></i></label>
      <button class="ib" data-act="cell-up" data-id="${c.id}" title="${tr('上移', 'Move up')}" aria-label="${tr('上移', 'Move up')}">${ic('up')}</button>
      <button class="ib" data-act="cell-down" data-id="${c.id}" title="${tr('下移', 'Move down')}" aria-label="${tr('下移', 'Move down')}">${ic('down')}</button>
      <button class="ib" data-act="cell-dup" data-id="${c.id}" title="${tr('复制这一格', 'Duplicate this cell')}" aria-label="${tr('复制', 'Duplicate')}">${ic('copy')}</button>
      <button class="ib danger${S.delArm === c.id ? ' arm' : ''}" data-act="cell-del" data-id="${c.id}" title="${S.delArm === c.id ? tr('再点一次确认删除', 'Click again to confirm') : tr('删除', 'Delete')}" aria-label="${tr('删除', 'Delete')}">${S.delArm === c.id ? '<span class="armt">' + tr('确认?', 'Sure?') + '</span>' : ic('trash')}</button>
    </div>`;
  if (open) {
    if (sb) {
      h += blockBannerHTML(T, c, sb)
        + `<div class="ed blk"><pre class="bd" aria-hidden="true">${hlBlock(sb.text, pos)}</pre><textarea data-in="block-text" data-ch="cell-commit" data-bid="${sb.id}" data-id="${c.id}" data-pos="${pos}" spellcheck="false" rows="3">\n${esc(sb.text)}</textarea></div>${cellFooterHTML(T, stage, pos, c)}`;
    } else {
      h += `<div class="ed"><pre class="bd" aria-hidden="true">${hl(c.text, pos)}</pre><textarea data-in="cell-text" data-ch="cell-commit" data-id="${c.id}" data-pos="${pos}" spellcheck="false" rows="3">\n${esc(c.text)}</textarea></div>${cellFooterHTML(T, stage, pos, c)}`;
    }
    if (peers.length && c.text !== c.orig) {
      h += `<div class="shared-banner">${ic('link')}<div>${tr('这一格和其它 ' + peers.length + ' 个 marketplace 的模板原本一字不差：', 'This cell was identical, word for word, in the prompts of ' + peers.length + ' other ' + plural(peers.length, 'marketplace', 'marketplaces') + ': ')}<b>${esc(peers.map(p => p.U.name).join(tr('、', ', ')))}</b>${tr('。你改的只影响当前模板，除非同步过去。', '. Your edit only affects this prompt unless you sync it over.')}</div>
        <button class="btn xs" data-act="cell-sync" data-id="${c.id}">${tr('同步到这 ' + peers.length + ' 个模板', 'Sync to ' + (peers.length === 1 ? 'that prompt' : 'these ' + peers.length + ' prompts'))}</button></div>`;
    }
  } else if (sb) {
    h += `<div class="cell-pv" data-act="cell-toggle" data-id="${c.id}"><span class="chip b">${esc(sb.name)}</span> <span class="mut">${esc(sb.text.replace(/\s+/g, ' ').slice(0, 170))}${sb.text.length > 170 ? '…' : ''}</span></div>`;
  } else {
    h += `<div class="cell-pv" data-act="cell-toggle" data-id="${c.id}">${c.text.trim() ? chipify(c.text, T, 'cell', pos, stage) : '<span class="mut">' + tr('（空）', '(empty)') + '</span>'}</div>`;
  }
  return h + '</div>';
}

function addBar(T, stage, pos) {
  return `<div class="addbar"><button class="btn sm" data-act="cell-add" data-sp="${stage}.${pos}">${ic('plus')}${tr('添加一格', 'Add a cell')}</button>
    <button class="btn sm" data-act="copycell-open" data-sp="${stage}.${pos}">${ic('download')}${tr('从其它模板复制一格…', 'Copy a cell from another prompt…')}</button></div>`;
}

function slotPanel(T) {
  const si = slotInfo(T);
  const ok = '<span class="okt">✓ ' + tr('在白名单里', 'in the whitelist') + '</span>', bad = '<span class="badt">✗ ' + tr('不在白名单里', 'not in the whitelist') + '</span>';
  const rows = [];
  for (const s of si.slots) {
    if (s === 'attributes') rows.push(`<div class="srow"><span class="chip s">{attributes}</span><span>→ ${tr('把 ' + T.c1.attrs.length + ' 个 Attribute 打包成一行 ', 'packs ' + T.c1.attrs.length + ' ' + plural(T.c1.attrs.length, 'Attribute', 'Attributes') + ' into one line ')}<span class="mut">${T.c1.attrs.length ? '' : tr('（白名单是空的 → 渲染成 (none)）', '(the whitelist is empty → renders as (none))')}</span></span></div>`);
    else if (s === 'additional_verified_facts') rows.push(`<div class="srow"><span class="chip s">{additional_verified_facts}</span><span>→ ${tr('把除 features / long_description 之外的 Fact 打包成一行 ', 'packs every Fact except features / long_description into one line ')}<span class="mut">${tr('（现在是 ' + T.c1.facts.filter(f => !BUNDLE_EXCL.has(f)).length + ' 个）', '(currently ' + T.c1.facts.filter(f => !BUNDLE_EXCL.has(f)).length + ')')}</span></span></div>`);
    else if (s === 'content_plan') continue;
    else {
      const real = ALIAS[s] || s;
      const known = DATA.facts.includes(real);
      rows.push(`<div class="srow"><span class="chip s">{${esc(s)}}</span><span>→ ${known ? esc(real) + (ALIAS[s] ? tr('（别名）', ' (alias)') : '') : '<span class="badt">' + tr('不是任何 Fact 的名字', 'not the name of any Fact') + '</span>'} ${known ? (T.c1.facts.includes(real) ? ok : bad) : ''}</span></div>`);
    }
  }
  return `<div class="slotp"><div class="slotp-h">${ic('link')}${tr('模板里的 slot ↔ Fact / Attribute 白名单（自动联动）', 'Slots in the template ↔ the Fact / Attribute whitelist (linked automatically)')}</div>${rows.join('') || '<div class="mut">' + tr('模板里没有 {slot}。', 'The template has no {slot}.') + '</div>'}</div>`;
}

function cellsSection(T, stage, pos, title) {
  const cells = T[stage][pos] || [];
  let body = cells.length ? cells.map(c => cellHTML(T, stage, pos, c)).join('') : '<div class="empty-s">' + tr('还没有格子。', 'No cells yet.') + '</div>';
  body += addBar(T, stage, pos);
  if (pos === 'user' && stage === 'c1') body += slotPanel(T);
  if (pos === 'user' && stage === 'c2') body += `<div class="slotp"><div class="slotp-h">${ic('link')}${tr('Call 2 的 slot', 'Call 2 slot')}</div><div class="srow"><span class="chip s">{content_plan}</span><span>${tr('→ Call 1 的输出（JSON）。两段式下 Call 2 只靠它拿内容，看不到原始 Fact。', '→ Call 1\'s output (JSON). In a two-call prompt Call 2 gets its content only from this and cannot see the raw Facts.')}</span></div></div>`;
  return secWrap(stage + '.' + pos, title, cellMeta(T, stage, pos), body, '');
}

function wlSection(T) {
  const si = slotInfo(T);
  const chip = (kind, n) => {
    const used = kind === 'facts' ? si.factUsed(n) : si.attrUsed;
    return `<span class="wl ${used ? 'used' : 'unused'}" title="${used ? tr('模板里用到了', 'used in the template') : tr('模板里没用到', 'not used in the template')}"><i class="dot ${used ? 'ok' : 'dirty'}"></i>${esc(n)}<button class="x" data-act="wl-remove" data-kind="${kind}" data-name="${esc(n)}" aria-label="${tr('移除 ', 'Remove ')}${esc(n)}">${ic('x')}</button></span>`;
  };
  const body = `
    <div class="wl-row"><div class="wl-l">Fact for AI <small>${T.c1.facts.length} / ${DATA.facts.length}</small></div>
      <div class="wl-c">${T.c1.facts.map(n => chip('facts', n)).join('')}<button class="btn xs" data-act="wl-open" data-kind="facts">${ic('plus')}${tr('添加', 'Add')}</button></div></div>
    <div class="wl-row"><div class="wl-l">Attributes for AI <small>${T.c1.attrs.length} / ${DATA.attrs.length}</small></div>
      <div class="wl-c">${T.c1.attrs.map(n => chip('attrs', n)).join('')}<button class="btn xs" data-act="wl-open" data-kind="attrs">${ic('plus')}${tr('添加', 'Add')}</button></div></div>
    <div class="wl-row"><div class="wl-l">Required Any Of <small>${T.c1.reqAny.length ? T.c1.reqAny.length + ' / ' + T.c1.facts.length : ''}</small></div>
      <div class="wl-c">${T.c1.reqAny.map(n => {
        const ok = T.c1.facts.includes(n);
        return `<span class="wl ${ok ? 'used' : 'unused'}" title="${ok ? tr('至少要有其中一项有值，才会调用 AI', 'At least one of these must have a value for the AI to be called') : tr('不在 Fact for AI 白名单里：它永远拿不到值', 'Not in the Fact for AI whitelist: it can never have a value')}"><i class="dot ${ok ? 'ok' : 'drift'}"></i>${esc(n)}<button class="x" data-act="wl-remove" data-kind="req" data-name="${esc(n)}" aria-label="${tr('移除 ', 'Remove ')}${esc(n)}">${ic('x')}</button></span>`;
      }).join('')}${T.c1.reqAny.length ? '' : '<span class="mut">' + tr('留空 = 没有要求：每个产品都会调用 AI', 'Empty = no requirement: the AI is called for every product') + '</span>'}<button class="btn xs" data-act="wl-open" data-kind="req">${ic(T.c1.reqAny.length ? 'pencil' : 'plus')}${T.c1.reqAny.length ? tr('编辑', 'Edit') : tr('添加', 'Add')}</button></div></div>
    <div class="legend"><span><i class="dot ok"></i>${tr('模板里用到了', 'used in the template')}</span><span><i class="dot dirty"></i>${tr('白名单里有、模板里没用 → 不会发给模型', 'in the whitelist but not used in the template → not sent to the model')}</span></div>`;
  return secWrap('c1.wl', tr('Facts 与 Attributes 白名单', 'Facts and Attributes whitelist'), tr(T.c1.facts.length + ' 个 Fact · ' + T.c1.attrs.length + ' 个 Attribute', T.c1.facts.length + ' ' + plural(T.c1.facts.length, 'Fact', 'Facts') + ' · ' + T.c1.attrs.length + ' ' + plural(T.c1.attrs.length, 'Attribute', 'Attributes')), body, '');
}

/* ---------- Output Schema / Validation Rules ---------- */
function outlineRows(node, depth, name, out) {
  const t = node.type || (node.properties ? 'object' : '');
  const bits = [];
  if (node.enum) bits.push('enum ' + node.enum.join(' | '));
  if (node.minLength != null || node.maxLength != null) bits.push((node.minLength == null ? '' : node.minLength) + '–' + (node.maxLength == null ? '' : node.maxLength) + tr(' 字符', ' characters'));
  if (node.minItems != null || node.maxItems != null) bits.push((node.minItems == null ? '' : node.minItems) + '–' + (node.maxItems == null ? '' : node.maxItems) + tr(' 条', ' items'));
  const it = node.items;
  if (it && it.type !== 'object' && (it.minLength != null || it.maxLength != null)) bits.push(tr('每条 ', 'each ') + (it.minLength == null ? '' : it.minLength) + '–' + (it.maxLength == null ? '' : it.maxLength) + tr(' 字符', ' characters'));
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
  return p.ok ? '' : p.err + (/⟦/.test(txt) ? tr('（里面有没定义的变量）', ' (it has a variable that is not defined)') : '');
}
function schemaViewHTML(T, stage) {
  const bad = schemaProblem(T, stage);
  if (bad) return `<div class="errline">${ic('err')}${tr('JSON 有误：', 'Invalid JSON: ')}${esc(bad)}</div>`;
  const obj = schemaObj(T, stage);
  const rows = [];
  if (obj) outlineRows(obj, 0, '', rows);
  return `<div class="outline">${rows.map(r => `<div class="orow" style="padding-left:${r.depth * 16}px"><code class="on">${esc(r.name)}</code><span class="ot">${esc(r.type)}</span>${r.note ? `<span class="onote">${esc(r.note)}</span>` : ''}</div>`).join('') || '<span class="mut">' + tr('（空）', '(empty)') + '</span>'}</div>`;
}
// chips for the values of one enum field (rename / remove each) and a box to add one
function enumChipsHTML(n, stage) {
  const at = `data-stage="${stage}" data-path="${esc(n.path)}"`;
  return n.enum.map(v => typeof v !== 'string' ? `<span class="wl">${esc(String(v))}</span>`
      : `<span class="wl"><i class="dot ok"></i>${esc(v)}<button class="x" data-act="enum-rename" ${at} data-v="${esc(v)}" title="${tr('改名', 'Rename')}" aria-label="${tr('改名 ', 'Rename ')}${esc(v)}">${ic('pencil')}</button><button class="x" data-act="enum-del" ${at} data-v="${esc(v)}" title="${tr('删除这个值', 'Delete this value')}" aria-label="${tr('删除 ', 'Delete ')}${esc(v)}">${ic('x')}</button></span>`).join('')
    + `<input class="inp xs enum-new" data-ch="enum-add" ${at} placeholder="${tr('＋ 新值，回车', '+ new value, Enter')}" autocomplete="off" spellcheck="false" aria-label="${tr('给 ' + esc(n.path) + ' 加一个值', 'Add a value to ' + esc(n.path))}">`;
}
// the values of every enum field: chips to rename or remove one, and a box to add one
function enumEditorHTML(T, stage) {
  const nodes = nodesOf(T, stage).filter(n => n.enum);
  if (!nodes.length) return '';
  return `<div class="enumed"><div class="pb-h">${ic('list')}${tr('可选值', 'Allowed values')} <small class="mut">${tr('加、改名、删：Schema 和文字里的 ⟦enum:…⟧ 清单一起变', 'Add, rename, delete: the Schema and the ⟦enum:…⟧ lists in the text change together')}</small></div>${nodes.map(n => `<div class="enrow"><code>${esc(n.path)}</code>
    <span class="chiprow tight">${enumChipsHTML(n, stage)}</span></div>`).join('')}</div>`;
}
function schemaMetaHTML(T, stage) {
  if (schemaProblem(T, stage)) return '<span class="badt">' + tr('JSON 有误', 'Invalid JSON') + '</span>';
  const n = nodesOf(T, stage).length;
  const nv = tokensIn(schemaRaw(T, stage)).length;
  return n + tr(' 个字段', ' ' + plural(n, 'field', 'fields')) + (nv ? ' · ' + nv + tr(' 处变量', ' ' + plural(nv, 'variable', 'variables')) : '');
}

function jsonEd(attrs, text) {
  return `<div class="ed json"><pre class="bd" aria-hidden="true">${hlJson(text)}</pre><textarea ${attrs} spellcheck="false" rows="3">\n${esc(text)}</textarea></div>`;
}
function jsonVarSelect(T, stage, target) {
  const g = variableOptions(T, stage).find(x => x.label === tr('长度 / 条数', 'Lengths / counts'));
  if (!g) return '<span class="mut sm">' + tr('还没有变量：先在「字段与长度」里联动', 'No variables yet: link something under “Fields and lengths” first') + '</span>';
  return `<select class="sel xs" data-ch="ins-var-json" data-target="${target}"><option value="">${tr('插入变量…', 'Insert variable…')}</option>${g.opts.map(o => `<option value="${esc(o.v)}">${esc(o.label)}</option>`).join('')}</select>`;
}

function schemaSection(T, stage) {
  const key = stage + '.schema';
  const open = S.jsonOpen.has(key);
  const sb = schemaBlock(T, stage);
  const cell = schemaCell(T, stage);
  const blocks = blocksFor(T, stage, 'schema');
  const shareBar = sb ? '' : `<button class="btn xs blk" data-act="cell-share" data-sp="${key}" data-id="${cell.id}" title="${tr('把整份 Output Schema 放进共享库：别的 prompt 可以用同一份，改一处全部更新', 'Put the whole Output Schema in the shared library: other prompts can use the same one; edit it once and all update')}">${ic('link')}${tr('设为共享块…', 'Make a shared block…')}</button>
      ${blocks.length ? `<select class="sel xs blk" data-ch="schema-use-block" data-stage="${stage}" title="${tr('整份 Output Schema 换成一个共享块的引用（可以用 Ctrl+Z 撤销）', 'Replace the whole Output Schema with a reference to a shared block (Ctrl+Z undoes it)')}"><option value="">${tr('改用共享块…', 'Use a shared block…')}</option>${blocks.map(b => `<option value="${esc(b.name)}">${esc(b.name)}</option>`).join('')}</select>` : ''}`;
  const stageLabel = T.calls === 1 ? '' : stage === 'c1' ? tr('（Call 1 的输出 = Call 2 的输入）', '(Call 1\'s output = Call 2\'s input)') : tr('（最终文案）', '(the final copy)');
  const body = `${sb ? blockBannerHTML(T, cell, sb) + '<div class="mut sm">' + tr('改字段名、增删字段，改的是共享的这一份：用到它的 prompt 一起变，但它们各自的 System Prompt、Validation Rules 里的字段名要自己跟上（检查会提示）。「联动」不会改共享的 Schema 里的数字，要改请直接在这里写 ⟦limit:…⟧。', 'Renaming, adding or deleting fields changes the one shared copy: every prompt that uses it changes, but the field names in each prompt\'s own System Prompt and Validation Rules have to be followed up by hand (the checks will say). “Link” does not change numbers in a shared Schema; to do that, write ⟦limit:…⟧ right here.') + '</div>' : ''}
    <div data-sv="${stage}">${schemaViewHTML(T, stage)}</div>
    ${enumEditorHTML(T, stage)}
    <div class="jtools"><button class="btn xs" data-act="json-toggle" data-key="${key}">${open ? tr('收起 JSON', 'Hide JSON') : tr('编辑 JSON', 'Edit JSON')}</button>
      ${open ? jsonVarSelect(T, stage, 'schema:' + stage) : ''}${shareBar}<span class="mut sm">${tr('数字可以换成变量，和 System Prompt、Validation 用同一个值', 'Numbers can be variables, sharing one value with the System Prompt and Validation')}</span></div>
    ${open ? jsonEd(`data-in="schema-text" data-stage="${stage}"`, schemaRaw(T, stage)) : ''}`;
  return secWrap(key, 'Output Schema ' + `<small class="mut">${stageLabel}</small>`, schemaMetaHTML(T, stage) + (sb ? ' · <span class="badge blk">🔗 ' + tr('共享', 'Shared') + '</span>' : ''), body, '');
}

function validationProblems(T) {
  const vi = validationInfo(T, ownerStage(T));
  const probs = [];
  if (vi.bad) probs.push(tr('不是合法的 JSON：', 'Not valid JSON: ') + vi.err);
  if (vi.schemaLike) probs.push(tr('这是一份 JSON Schema，不是校验规则 → 代码读不到任何规则', 'This is a JSON Schema, not validation rules → the code finds no rules'));
  else {
    if (vi.unknownTop.length) probs.push(tr('不认识的字段：', 'Unknown fields: ') + vi.unknownTop.join(tr('、', ', ')));
    if (vi.ignored.length) probs.push(tr('代码不认、不会生效的键：', 'Keys the code does not recognise (no effect): ') + vi.ignored.join(tr('、', ', ')));
  }
  return probs;
}
const validationProblemsHTML = T => validationProblems(T).map(x => `<div class="errline warn">${ic('warn')}${esc(x)}</div>`).join('');
function validationMetaHTML(T) {
  const probs = validationProblems(T);
  const nv = tokensIn(T.validation).length;
  return probs.length ? '<span class="badt">' + tr(probs.length + ' 个问题', probs.length + ' ' + plural(probs.length, 'problem', 'problems')) + '</span>' : String(T.validation || '').trim() ? tr('已设置', 'Set') + (nv ? ' · ' + nv + tr(' 处变量', ' ' + plural(nv, 'variable', 'variables')) : '') : tr('空', 'Empty');
}

function validationSection(T) {
  const stage = ownerStage(T);
  const open = S.jsonOpen.has('validation');
  const body = `<div data-vv>${validationProblemsHTML(T)}</div>
    <div class="jtools"><button class="btn xs" data-act="json-toggle" data-key="validation">${open ? tr('收起 JSON', 'Hide JSON') : tr('编辑 JSON', 'Edit JSON')}</button>
      ${open ? jsonVarSelect(T, stage, 'validation') : ''}<span class="mut sm">${tr('字段名要和 Output Schema 一致；数字可以用变量', 'Field names must match the Output Schema; numbers can be variables')}</span></div>
    ${open ? jsonEd('data-in="valid-text"', T.validation) : ''}
    <div class="mut sm">${tr('校验代码读取的键：min/max_chars、min/max_words、target_min/max_words、exact_items、item_min/max_words、target_item_min/max_words、total_min/max_words、item_min/max_chars、total_min/max_chars。其它键写了也不会生效。', 'The keys the validation code reads: min/max_chars, min/max_words, target_min/max_words, exact_items, item_min/max_words, target_item_min/max_words, total_min/max_words, item_min/max_chars, total_min/max_chars. Any other key has no effect.')}</div>`;
  return secWrap('validation', 'Validation Rules <small class="mut">' + tr('（Call 2 · 内容校验）', '(Call 2 · content validation)') + '</small>', validationMetaHTML(T), body, '');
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
    case 'linked': return `<span class="okt">✓ ${tr('联动 ' + r.toks + ' 处', 'linked in ' + r.toks + ' ' + plural(r.toks, 'place', 'places'))}</span>`;
    case 'partial': return `<span class="okt">${tr('联动 ' + r.toks + ' 处', 'linked in ' + r.toks + ' ' + plural(r.toks, 'place', 'places'))}</span> <span class="mut">· ${tr(r.plain.length + ' 处是普通文字', r.plain.length + ' as plain text')}</span>`;
    case 'plain': return `<span class="okt">✓ ${tr('提到 ' + r.plain.length + ' 处', 'mentioned in ' + r.plain.length + ' ' + plural(r.plain.length, 'place', 'places'))}</span> <span class="mut">${tr('普通文字', 'plain text')}</span>`;
    case 'amb': return `<span class="okt">✓ ${tr('提到 ' + r.amb + ' 处', 'mentioned in ' + r.amb + ' ' + plural(r.amb, 'place', 'places'))}</span>`;
    case 'via': return r.viaParent ? '<span class="mut">✓ ' + tr('随上一级字段一起用', 'used together with its parent field') + '</span>' : r.map && r.map.cell ? `<span class="mut">→ Call 2 · # ${esc(r.map.cell.title)}</span>` : '<span class="mut">✓ ' + tr('随子字段', 'used through its sub-fields') + '</span>';
    case 'word': return '<span class="mut" title="' + tr('名字是普通单词，没法按名字判断 Call 2 有没有用到', 'The name is an ordinary word, so there is no telling by name whether Call 2 uses it') + '">' + tr('无法自动判断', 'Cannot tell automatically') + '</span>';
    default: return '<span class="badt">' + tr('Call 2 没用到', 'Not used by Call 2') + '</span>';
  }
}

function fieldsTableHTML(T, stage, A) {
  if (!A.nodes.length) return '<div class="mut">' + tr('Output Schema 里没有字段，或者它不是合法的 JSON。', 'The Output Schema has no fields, or it is not valid JSON.') + '</div>';
  const owner = stage === ownerStage(T);
  const cross = stage === 'c1' && T.calls === 2 ? crossInfo(T) : null;
  const xr = path => (cross ? cross.rows.find(r => r.node.path === path) : null);
  const rows = A.nodes.map(n => {
    const cells = !n.parent ? T[stage].system.filter(c => boundNode(c, A.nodes) === n) : [];
    let cellCol;
    if (!n.parent) {
      cellCol = cells.length
        ? cells.map(c => `<button class="lnk" data-act="cell-goto" data-id="${c.id}"># ${esc(c.title || tr('无标题', 'untitled'))}</button>`).join(' ')
        : '<span class="badt">' + tr('没有对应的格子', 'no matching cell') + '</span> <button class="btn xs" data-act="field-scaffold" data-stage="' + stage + '" data-path="' + esc(n.path) + '">' + tr('新建格子', 'Create the cell') + '</button>';
    } else {
      const k = mentionCount(T, stage, n);
      cellCol = k ? `<span class="okt">✓ ${tr('文字里提到 ' + k + ' 次', 'mentioned ' + k + ' ' + plural(k, 'time', 'times') + ' in the text')}</span>` : '<span class="mut">' + tr('文字里没提到', 'not mentioned in the text') + '</span>';
    }
    let val = !n.parent && owner ? (validationHasKey(T, n.name) ? '<span class="okt">✓</span>' : '<span class="mut">—</span>') : '';
    if (cross) {
      const r = xr(n.path);
      if (r) val = crossStateHTML(r) + (r.state === 'unused' || r.state === 'word' || r.state === 'plain' ? ` <button class="btn xs" data-act="cross-ref-open" data-path="${esc(n.path)}">${r.state === 'plain' ? tr('联动', 'Link') : tr('引用', 'Reference')}</button>` : '');
    }
    return `<div class="frow">
      <span class="fname" style="padding-left:${n.depth * 16}px"><code>${esc(n.name)}</code></span>
      <span class="ftype">${esc(nodeTypeLabel(n))}</span>
      <span class="freq"><input type="checkbox" data-ch="field-req" data-stage="${stage}" data-path="${esc(n.path)}" ${n.required ? 'checked' : ''} aria-label="${tr('必填', 'Required')}"></span>
      <span class="fcell">${cellCol}</span>
      <span class="fval">${val}</span>
      <span class="fact"><button class="ib" data-act="field-rename" data-stage="${stage}" data-path="${esc(n.path)}" title="${tr('改名（Schema、校验、文字里的变量一起改）', 'Rename (the Schema, Validation and the variables in the text change together)')}" aria-label="${tr('改名', 'Rename')}">${ic('pencil')}</button><button class="ib danger" data-act="field-del" data-stage="${stage}" data-path="${esc(n.path)}" title="${tr('删除这个字段', 'Delete this field')}" aria-label="${tr('删除', 'Delete')}">${ic('trash')}</button></span>
    </div>`;
  }).join('');
  return `<div class="ftable${cross ? ' xc' : ''}"><div class="frow head"><span>${tr('字段', 'Field')}</span><span>${tr('类型', 'Type')}</span><span>${tr('必填', 'Required')}</span><span>${tr('System Prompt 里讲它的格子', 'Its cell in the System Prompt')}</span><span>${cross ? tr('Call 2 用到了吗', 'Used by Call 2?') : owner ? tr('校验', 'Validation') : ''}</span><span></span></div>${rows}</div>`;
}

function limitsTableHTML(T, stage, A) {
  if (!A.groups.length) return '<div class="mut">' + tr('没有从 System Prompt 文字、Output Schema 或 Validation Rules 里识别到长度 / 条数。', 'No lengths / counts were found in the System Prompt text, the Output Schema or the Validation Rules.') + '</div>';
  const place = (g, w) => {
    const parts = [];
    if (g.tok[w]) parts.push(`<span class="okt" title="${tr('这里用的是变量', 'This place uses the variable')}">✓ ${tr(g.tok[w] + ' 处变量', g.tok[w] + ' ' + plural(g.tok[w], 'variable', 'variables'))}</span>`);
    const lit = g[w];
    if (lit) {
      const txt = limitRange(lit);
      const unsup = w === 'v' && lit.occ.some(o => !o.sup);
      parts.push(unsup ? `<span class="ign" title="${tr('校验代码不读这个键，写了也不会生效', 'The validation code does not read this key; it has no effect')}">${esc(txt)} <small>${tr('不生效', 'no effect')}</small></span>` : `<span class="${g.mismatch ? 'cf' : ''}">${esc(txt)}</span>${g.L ? ' <small class="mut">' + tr('写死', 'fixed') + '</small>' : ''}`);
    }
    return parts.length ? parts.join(' ') : '<span class="mut">—</span>';
  };
  const STATUS = { linked: ['ok', tr('已联动', 'Linked')], partial: ['warn', tr('部分联动', 'Partly linked')], candidate: ['', tr('可联动', 'Can link')], single: ['', tr('仅一处', 'Only one place')], broken: ['bad', tr('变量没定义', 'Variable undefined')] };
  const rows = A.groups.map(g => {
    const st = STATUS[g.status];
    const num = b => `<input class="num" type="number" data-in="limit-num" data-stage="${stage}" data-key="${esc(g.key)}" data-b="${b}" value="${g.L && g.L[b] != null ? g.L[b] : ''}">`;
    const val = g.L ? (g.metric === 'items' && g.L.min === g.L.max ? num('val') : `${num('min')}<span class="mut"> – </span>${num('max')}`) : '<span class="mut">—</span>';
    const act = g.L
      ? `<button class="ib" data-act="limit-unlink" data-stage="${stage}" data-key="${esc(g.key)}" title="${tr('展开成普通数字（取消联动）', 'Turn into plain numbers (unlink)')}" aria-label="${tr('取消联动', 'Unlink')}">${ic('unlink')}</button>${g.status === 'partial' ? `<button class="btn xs" data-act="link-open" data-stage="${stage}" data-key="${esc(g.key)}">${tr('补齐', 'Complete')}</button>` : ''}`
      : g.status === 'broken' ? '' : `<button class="btn xs" data-act="link-open" data-stage="${stage}" data-key="${esc(g.key)}">${tr('联动', 'Link')}</button>`;
    return `<tr class="${g.mismatch && g.status !== 'linked' ? 'mm' : ''}">
      <td class="mcol"><code>${esc(g.field)}</code><div class="mlab">${esc(M_LABEL[g.metric] || g.metric)}</div><div class="stline">${st[0] ? `<span class="badge ${st[0]}">${st[1]}</span>` : `<span class="mut">${st[1]}</span>`}${g.mismatch && g.status !== 'linked' ? ' <span class="badge warn">' + tr('对不上', 'Mismatch') + '</span>' : ''}</div></td>
      <td class="nw">${val}</td><td>${place(g, 'p')}</td><td>${place(g, 's')}</td><td>${place(g, 'v')}</td><td class="nw">${act}</td></tr>`;
  }).join('');
  return `<div class="tablewrap"><table class="lt"><thead><tr><th>${tr('指标', 'Metric')}</th><th>${tr('值（变量）', 'Value (variable)')}</th><th>${tr('System Prompt 文字', 'System Prompt text')}</th><th>Output Schema</th><th>Validation Rules</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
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
    if (g.add.length) rows.push(`<div class="cp add">${ic('plus')}<div>${tr('「# ' + esc(cell.title) + '」的清单里有 ', 'The list in “# ' + esc(cell.title) + '” has ')}<b>${names(g.add).map(esc).join(tr('、', ', '))}</b>${tr('，Output Schema 里没有', ', which the Output Schema does not have')}</div><button class="btn xs primary" data-act="sync-fields" data-stage="${stage}" data-id="${cell.id}">${tr('补进 Output Schema', 'Add to the Output Schema')}</button></div>`);
    if (g.fill.length) rows.push(`<div class="cp fill">${ic('list')}<div>${tr('Output Schema 里有 ', 'The Output Schema has ')}<b>${names(g.fill).map(esc).join(tr('、', ', '))}</b>${tr('，「# ' + esc(cell.title) + '」的清单里没写', ', which the list in “# ' + esc(cell.title) + '” does not mention')}</div><button class="btn xs" data-act="sync-fields" data-stage="${stage}" data-id="${cell.id}">${tr('补进清单', 'Add to the list')}</button></div>`);
  }
  for (const p of fs.props) rows.push(`<div class="cp add">${ic('plus')}<div>${tr('「# ' + esc(p.cell.title) + '」像是在新增字段 ', '“# ' + esc(p.cell.title) + '” looks like it adds the field ')}<b>${esc(p.name)}</b>${tr('（' + p.children.map(esc).join('、') + '）', ' (' + p.children.map(esc).join(', ') + ')')}</div><button class="btn xs primary" data-act="prop-apply" data-stage="${stage}" data-id="${p.cell.id}">${tr('新增字段 ', 'Add the field ')}${esc(p.name)}</button></div>`);
  return `<div class="syncp"><label class="chk"><input type="checkbox" data-ch="auto-field" ${S.autoField ? 'checked' : ''}>${tr('自动补全：在 System Prompt 的字段清单里新写一个名字，离开这一格时自动加进 Output Schema（可撤销）', 'Auto-complete: write a new name in a System Prompt field list and it is added to the Output Schema when you leave the cell (undoable)')}</label>
    ${rows.length ? `<div class="cprop open">${rows.join('')}</div>` : '<div class="mut sm">' + tr('System Prompt 里的字段清单和 Output Schema 现在是对得上的。', 'The field lists in the System Prompt match the Output Schema.') + '</div>'}</div>`;
}

// Call 1's output fields <-> what Call 2's System Prompt uses
function crossSectionHTML(T) {
  const ci = crossInfo(T);
  if (!ci) return '';
  const rows = ci.rows.map(r => {
    const act = r.state === 'plain' || r.state === 'partial' ? `<button class="btn xs" data-act="cross-link" data-path="${esc(r.node.path)}">${tr('联动', 'Link')}</button>`
      : r.state === 'unused' || r.state === 'word' ? `<button class="btn xs" data-act="cross-ref-open" data-path="${esc(r.node.path)}">${tr('让 Call 2 引用…', 'Make Call 2 use it…')}</button>` : '';
    return `<div class="xrow ${r.state}"><span class="xn" style="padding-left:${r.node.depth * 16}px"><code>${esc(r.node.name)}</code></span><span class="xst">${crossStateHTML(r)}</span><span class="xa">${act}</span></div>`;
  }).join('');
  const dang = ci.dangling.map(d => `<div class="cp warn">${ic('warn')}<div>${tr('Call 2 提到了 ', 'Call 2 mentions ')}<code>${esc(d.name)}</code>${tr('，Call 1 的输出里没有这个字段（在「# ' + esc(d.cell.title) + '」）', ', but Call 1\'s output has no such field (in “# ' + esc(d.cell.title) + '”)')}</div><button class="btn xs" data-act="cross-newfield" data-name="${esc(d.name)}">${tr('在 Call 1 里新增', 'Add it to Call 1')}</button><button class="btn xs" data-act="cell-goto" data-id="${d.cell.id}">${tr('定位', 'Go to it')}</button></div>`).join('');
  return `<div class="ct-h">${tr('Call 1 的输出 → Call 2 的 System Prompt', 'Call 1\'s output → Call 2\'s System Prompt')} <small>${tr('Call 2 只靠 Call 1 的输出拿内容：这里看哪些字段被用到、哪些被漏掉', 'Call 2 gets its content only from Call 1\'s output: see which fields are used and which are missed')}</small></div>
    <div class="xtable">${rows}</div>
    ${dang ? `<div class="cprop open">${dang}</div>` : ''}
    <div class="ct-bar">${ci.nPlain ? `<button class="btn sm primary" data-act="cross-link">${ic('link')}${tr('把 Call 2 里直接写的 ' + ci.nPlain + ' 处字段名换成引用（⟦in:…⟧）', 'Turn the ' + ci.nPlain + ' ' + plural(ci.nPlain, 'field name', 'field names') + ' written directly in Call 2 into references (⟦in:…⟧)')}</button>` : ''}
      ${ci.unused.length ? `<button class="btn sm" data-act="cross-ref-open">${ic('plus')}${tr('让 Call 2 引用没用到的 ' + ci.unused.length + ' 个字段…', 'Make Call 2 use the ' + ci.unused.length + ' unused ' + plural(ci.unused.length, 'field', 'fields') + '…')}</button>` : '<span class="okt">' + tr('Call 1 的字段 Call 2 都用到了', 'Call 2 uses every Call 1 field') + '</span>'}
      <span class="mut sm">${tr('引用 = Call 1 里改名 / 删除这个字段，Call 2 的文字跟着变，不会悬空', 'A reference means: rename / delete the field in Call 1 and Call 2\'s text follows; nothing dangles')}</span></div>`;
}

function contractMeta(T, stage, A) {
  const nLinked = A.groups.filter(g => g.status === 'linked').length;
  const nBad = A.groups.filter(g => g.mismatch && g.status !== 'linked').length;
  return `${topNodes(A.nodes).length} ${tr('个字段', plural(topNodes(A.nodes).length, 'field', 'fields'))} · ${A.groups.length} ${tr('项长度 / 条数', plural(A.groups.length, 'length / count', 'lengths / counts'))}` + (nLinked ? ` · <span class="okt">${nLinked} ${tr('项已联动', 'linked')}</span>` : '') + (nBad ? ` · <span class="badt">${nBad} ${tr('项对不上', 'mismatched')}</span>` : '');
}

function contractSection(T, stage) {
  const A = analyzeStage(T, stage);
  const L = (T.L && T.L[stage]) || {};
  const nCand = A.groups.filter(g => g.status === 'candidate' || g.status === 'partial').length;
  const nLists = listProposals(T, stage).filter(p => !p.cell.text.includes(p.token)).length;
  const nTok = Object.keys(L).length + stageCellsAll(T, stage).reduce((n, c) => n + tokensIn(c.text).filter(t => /^(fields|enum|field):/.test(t.name)).length, 0);
  const body = `<div class="ct-intro">${tr('字段和长度要求同时写在 <b>System Prompt 的文字</b>、<b>Output Schema</b>、<b>Validation Rules</b> 里。这里把三处连起来：改一处，另外两处跟着变。', 'What a field must look like is written in three places at once: the <b>System Prompt text</b>, the <b>Output Schema</b> and the <b>Validation Rules</b>. This section ties them together: change one and the other two follow.')}</div>
    <div class="ct-h">${tr('字段', 'Fields')} <small>${tr('在 System Prompt 里新写一个字段 → Output Schema（和校验）跟上；Output Schema 里的字段 ↔ 讲它的格子', 'Write a new field in the System Prompt → the Output Schema (and Validation) follow; each Output Schema field ↔ the cell that talks about it')}</small></div>
    ${syncPanelHTML(T, stage)}
    ${fieldsTableHTML(T, stage, A)}
    <div class="ct-bar"><button class="btn sm" data-act="field-add" data-stage="${stage}">${ic('plus')}${tr('添加字段', 'Add a field')}</button><span class="mut sm">${tr('也可以在任意一格的底部点「新字段…」：这一格讲它，Schema / 校验 / Call 2 一起加', 'You can also click “New field…” at the bottom of any cell: that cell talks about it, and the Schema / Validation / Call 2 get it too')}</span></div>
    ${stage === 'c2' ? crossSectionHTML(T) : ''}
    <div class="ct-h">${tr('长度 / 条数', 'Lengths / counts')} <small>${tr('用变量，在文字、Schema、校验里写同一个值', 'Use a variable: the text, the Schema and the Validation share one value')}</small></div>
    <div class="lim-sum">${nCand || nLists ? `<button class="btn sm primary" data-act="link-open" data-stage="${stage}">${ic('link')}${tr('联动全部可联动项（' + nCand + ' 项数字 · ' + nLists + ' 个清单）', 'Link everything that can be linked (' + nCand + ' ' + plural(nCand, 'number', 'numbers') + ' · ' + nLists + ' ' + plural(nLists, 'list', 'lists') + ')')}</button>` : '<span class="okt">' + tr('没有待联动的项', 'Nothing left to link') + '</span>'}
      ${nTok ? `<button class="btn sm" data-act="flatten-open" data-stage="${stage}" title="${tr('把所有变量展开成普通文字', 'Turn every variable into plain text')}">${ic('unlink')}${tr('全部展开成文字', 'Turn all into text')}</button>` : ''}</div>
    ${limitsTableHTML(T, stage, A)}`;
  return secWrap(stage + '.contract', tr('字段与长度', 'Fields and lengths') + ' <small class="mut">' + tr('（联动 System Prompt · Schema · 校验）', '(linking System Prompt · Schema · Validation)') + '</small>', contractMeta(T, stage, A), body, '');
}

function modelSection(T, stage) {
  const key = stage + '.model';
  const c = T[stage];
  const mopts = stage === 'c1' ? DATA.options.c1model : DATA.options.c2model;
  const sel = (id, val, list, extra) => `<label class="fld"><span>${id}</span><select class="sel" data-ch="model" data-stage="${stage}" data-f="${extra}">${list.map(o => `<option${o === val ? ' selected' : ''}>${esc(o)}</option>`).join('')}${list.includes(val) ? '' : `<option selected>${esc(val || tr('（未设置）', '(not set)'))}</option>`}</select></label>`;
  const body = `<div class="row2">${sel(stage === 'c1' && T.calls === 2 ? 'Call 1 Model' : stage === 'c1' ? 'Model' : 'Call 2 Model', c.model, mopts, 'model')}
    ${stage === 'c1' ? sel('Photo', c.photo, DATA.options.photo, 'photo') : ''}</div>
    <div class="mut sm">${tr('最大输出 token 由模型自动决定（gpt-6.1-terra / gpt-6-luna = 10000）。', 'The maximum output tokens are decided by the model automatically (gpt-6.1-terra / gpt-6-luna = 10000). ')}${stage === 'c1' ? tr('Photo = 这个 prompt 的几次尝试里还会带着产品图。', 'Photo = the product photo is also sent in some attempts of this prompt.') : ''}</div>`;
  return secWrap(key, T.calls === 1 ? tr('模型与 Photo', 'Model and Photo') : stage === 'c1' ? tr('Call 1 模型与 Photo', 'Call 1 model and Photo') : tr('Call 2 模型', 'Call 2 model'), c.model || '', body, '');
}

function sectionKeys(T, stage) {
  if (T.calls === 1) return ['c1.system', 'c1.optim', 'c1.user', 'c1.wl', 'c1.contract', 'c1.schema', 'validation', 'c1.model'];
  return stage === 'c1' ? ['c1.system', 'c1.optim', 'c1.user', 'c1.wl', 'c1.contract', 'c1.schema', 'c1.model'] : ['c2.system', 'c2.user', 'c2.contract', 'c2.schema', 'validation', 'c2.model'];
}

function sectionHTML(T, key) {
  switch (key) {
    case 'c1.system': return cellsSection(T, 'c1', 'system', 'System Prompt');
    case 'c1.optim': return cellsSection(T, 'c1', 'optim', 'Optimization preferences <small class="mut">' + tr('（接在 System Prompt 后面）', '(follows the System Prompt)') + '</small>');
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
  if (S.status === 'loading') { el.innerHTML = '<div class="empty">' + ic('loader', 'spin') + ' ' + tr('正在读取 Airtable 和 Supabase…', 'Reading Airtable and Supabase…') + '</div>'; return; }
  if (S.status === 'denied') {
    el.innerHTML = `<div class="empty denied" id="denied">${ic('lock')}<div><b>${tr('这个账号不能使用 Prompt Assistant', 'This account cannot use Prompt Assistant')}</b>
      <div class="mut">${S.who ? tr('你现在登录的是 ' + esc(S.who) + '，它没有这个权限（reviewer 或已停用）。', 'You are signed in as ' + esc(S.who) + ', which has no access (a reviewer or deactivated account).') : tr('你现在登录的账号没有这个权限（reviewer 或已停用）。', 'The account you are signed in with has no access (a reviewer or deactivated account).')}${tr('需要用的话，请找 admin。', ' If you need it, ask an admin.')}</div></div>
      <a class="btn" href="/">${tr('回到首页', 'Back to the home page')}</a></div>`;
    return;
  }
  if (S.status === 'error') { el.innerHTML = '<div class="empty err">' + ic('err') + '<div><b>' + tr('没能启动', 'Could not start') + '</b><div class="mut">' + esc(S.fatal) + '</div></div><button class="btn primary" data-act="reload-all">' + tr('重试', 'Try again') + '</button></div>'; return; }
  if (!T) { el.innerHTML = '<div class="empty">' + (S.tpls.length ? tr('选一个模板', 'Pick a prompt') : tr('还没有 prompt。Airtable 的 Prompt Manager 里没有可导入的行 —— 点左上角「新建」从空白开始。', 'No prompts yet. There are no rows to import in the Airtable Prompt Manager — click “New” at the top left to start from blank.')) + '</div>'; return; }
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
      sysHtml += `<span class="pseg" data-seg="${c.id}" data-label="${esc(c.title || tr('(无标题)', '(untitled)'))}">${esc((c.title ? '# ' + c.title : '') + c.headSep)}${chipify(c.text, T, 'preview', pos, stage)}</span>${esc(c.gap)}`;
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
  const stageName = !two ? tr('单次调用', 'Single call') : stage === 'c1' ? 'Call 1 · SELECT' : 'Call 2 · WRITE';
  return `<div class="pv-top">
      ${two ? `<div class="seg sm"><button class="${stage === 'c1' ? 'on' : ''}" data-act="pv-stage" data-s="c1">Call 1</button><button class="${stage === 'c2' ? 'on' : ''}" data-act="pv-stage" data-s="c2">Call 2</button></div>` : '<span class="badge">' + tr('单次调用', 'Single call') + '</span>'}
      <span class="sp"></span>
      <label class="chk sm"><input type="checkbox" data-ch="pv-bounds" ${S.pvBounds ? 'checked' : ''}>${tr('显示格子边界', 'Show cell boundaries')}</label></div>
    <div class="pv-note">${tr('模型实际收到的内容（' + stageName + '）。点任意一段，跳到对应的格子。', 'What the model actually receives (' + stageName + '). Click any part to jump to its cell.')}</div>
    <div class="legend3"><span><span class="rv">830–1300</span>${tr('变量：和 Schema、校验共用的值', 'variable: a value shared with the Schema and Validation')}</span><span><span class="chip s">{slot}</span>${tr('User Template：生成时按产品填', 'User Template: filled in per product when listings are generated')}</span><span><span class="chip w">{{…}}</span>${tr('没人填，原样发出', 'nobody fills it; goes out as it is')}</span><span><span class="lit">{x}</span>${tr('System Prompt 里：原样发出', 'in a System Prompt: goes out as it is')}</span></div>
    <div class="pv-msg"><div class="pv-label">SYSTEM MESSAGE <span>${fmt(sysText.length)} ${tr('字符', 'characters')} · ≈ ${fmt(Math.round(sysText.length / 4))} tokens</span></div>
      <pre class="pv-pre${S.pvBounds ? ' bounds' : ''}">${sysHtml || '<span class="mut">' + tr('（空）', '(empty)') + '</span>'}</pre></div>
    <div class="pv-msg"><div class="pv-label">USER MESSAGE <span>${fmt(usrLen)} ${tr('字符 · 每个 {slot} 在生成时替换成这个型号的真实数据', 'characters · each {slot} is replaced with this product\'s real data when listings are generated')}</span></div>
      <pre class="pv-pre${S.pvBounds ? ' bounds' : ''}">${usrHtml || '<span class="mut">' + tr('（空）', '(empty)') + '</span>'}</pre></div>
    <div class="pv-msg"><div class="pv-label">RESPONSE FORMAT <span>OpenAI json_schema</span></div><pre class="pv-pre plain">${esc(sch)}</pre></div>`;
}

const SEV_ICON = { error: 'err', warn: 'warn', info: 'info' };
function checksHTML(T) {
  const r = runChecks(T);
  const head = `<div class="ck-sum">${r.err ? `<span class="badge bad">${tr(r.err + ' 个错误', r.err + ' ' + plural(r.err, 'error', 'errors'))}</span>` : ''}${r.warn ? `<span class="badge warn">${tr(r.warn + ' 个警告', r.warn + ' ' + plural(r.warn, 'warning', 'warnings'))}</span>` : ''}${r.info ? `<span class="badge">${tr(r.info + ' 条提示', r.info + ' ' + plural(r.info, 'note', 'notes'))}</span>` : ''}${!r.items.length ? '<span class="okt">' + tr('没有问题', 'No problems') + '</span>' : ''}</div>`;
  const list = r.items.map((i, n) => `<div class="lint ${i.sev}">
      <span class="lint-i">${ic(SEV_ICON[i.sev])}</span>
      <div class="lint-b"><div class="lint-t">${esc(i.title)}</div><div class="lint-d">${esc(i.detail)}</div>
        <div class="lint-a">${i.loc ? `<button class="btn xs" data-act="check-locate" data-n="${n}">${tr('定位', 'Go to it')}</button>` : ''}${i.fix ? `<button class="btn xs primary" data-act="check-fix" data-n="${n}">${esc(i.fix.label)}</button>` : ''}${i.fix2 ? `<button class="btn xs" data-act="check-fix" data-n="${n}" data-fix="2">${esc(i.fix2.label)}</button>` : ''}</div></div></div>`).join('');
  const oks = r.ok.length ? `<div class="ck-ok"><div class="ck-ok-h">${ic('check')}${tr(r.ok.length + ' 项通过', r.ok.length + ' passed')}</div>${r.ok.map(x => `<div>${esc(x)}</div>`).join('')}</div>` : '';
  return head + list + oks;
}

function diffRender(ops) {
  const keep = new Array(ops.length).fill(false);
  ops.forEach((o, i) => { if (o.t !== ' ') for (let k = Math.max(0, i - 2); k <= Math.min(ops.length - 1, i + 2); k++) keep[k] = true; });
  let html = '', skipped = 0;
  const flush = () => { if (skipped) { html += `<div class="dl skip">⋯ ${tr(skipped + ' 行未改动', skipped + ' unchanged ' + plural(skipped, 'line', 'lines'))}</div>`; skipped = 0; } };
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
  let h = `<div class="pv-top"><div class="seg sm"><button class="${vs === 'airtable' ? 'on' : ''}" data-act="diff-vs" data-v="airtable">${tr('对比 Airtable 现状', 'Compare with Airtable now')}</button>${base ? `<button class="${vs === 'prod' ? 'on' : ''}" data-act="diff-vs" data-v="prod">${tr('对比生产模板', 'Compare with production')}</button>` : ''}</div></div>`;
  if (vs === 'prod') {
    const keys = changedKeys(mine, toAirtable(base)).filter(k => k !== 'Prompt Name' && k !== 'Marketplace');
    h += `<div class="pv-note">${tr('「' + esc(T.name) + '」和它派生自的「' + esc(base.name) + '」（生产）相比，改了 ' + keys.length + ' 个字段。左边是生产，右边是这个测试。', '“' + esc(T.name) + '” compared with the production prompt “' + esc(base.name) + '” it was forked from: ' + keys.length + ' ' + plural(keys.length, 'field', 'fields') + ' changed. Production on the left, this test on the right.')}</div>`;
    h += keys.length ? keys.map(k => diffBlock(k, toAirtable(base)[k], mine[k])).join('') : '<div class="empty-s">' + tr('和生产模板完全一致。', 'Identical to the production prompt.') + '</div>';
    return h;
  }
  const snap = S.at[T.id];
  if (!snap) {
    const filled = AT_FIELDS.filter(k => String(mine[k]).trim());
    return h + `<div class="pv-note">${tr('Airtable 的 Prompt Manager 里还没有这一行。推送会新建一行（Prompt Code 由 Airtable 自动分配），写入 ' + filled.length + ' 个字段：', 'This row is not in the Airtable Prompt Manager yet. A push creates it (Airtable assigns the Prompt Code) and writes ' + filled.length + ' ' + plural(filled.length, 'field', 'fields') + ':')}</div>
      <div class="newrow">${filled.map(k => `<span class="badge">${esc(k)}</span>`).join('')}</div>`;
  }
  const drift = T.last ? changedKeys(snap, T.last) : [];
  if (drift.length) {
    h += `<div class="drift"><div class="drift-h">${ic('warn')}${tr('Airtable 里有你没拉回的改动（' + drift.map(esc).join('、') + '）', 'Airtable has changes you have not pulled in (' + drift.map(esc).join(', ') + ')')}</div>
      <div class="mut sm">${tr('上次推送 / 导入之后，有人直接在 Airtable 里改过。推送会把它覆盖掉；你也可以先把它拉回成格子。', 'Someone edited it directly in Airtable since the last push / import. A push would overwrite that; you can also pull it back into cells first.')}</div>
      ${drift.map(k => diffBlock(k, T.last[k], snap[k], tr('别人改的', 'changed by someone else'))).join('')}
      <div class="drift-a"><button class="btn sm" data-act="diff-pull">${ic('download')}${tr('拉回 Airtable 的版本（放弃我没推送的改动）', 'Pull in the Airtable version (drop my unpushed changes)')}</button><button class="btn sm ghost" data-act="diff-keep">${tr('保留我的，下次推送覆盖', 'Keep mine; the next push overwrites it')}</button></div></div>`;
  }
  const keys = changedKeys(mine, snap);
  h += `<div class="pv-note">${tr('我这边 vs Airtable 现状：', 'Mine vs Airtable now: ')}${keys.length ? tr(keys.length + ' 个字段有改动，左边是 Airtable 现状，右边是推送后的样子。', keys.length + ' ' + plural(keys.length, 'field', 'fields') + ' changed; Airtable now on the left, what a push would leave on the right.') : tr('没有未推送的改动。', 'No unpushed changes.')}</div>`;
  h += keys.map(k => diffBlock(k, snap[k], mine[k])).join('');
  if (!keys.length) h += '<div class="empty-s">' + tr('没有改动。试着改一格，再回来看。', 'No changes. Edit a cell and come back.') + '</div>';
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
  el.innerHTML = `<div class="stabs">${tab('preview', tr('预览', 'Preview'))}${tab('checks', tr('检查', 'Checks'), r.err + r.warn, r.err ? 'bad' : 'warn')}${tab('diff', tr('对比', 'Diff'), dn)}</div><div class="side-body" id="side-body">${body}</div>`;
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
    if (chip) { chip.className = 'stchip ' + (st.dot || st.k); chip.innerHTML = `<i class="dot ${st.dot || st.k}"></i>${st.label}`; }
    const n = S.at[T.id] ? changedKeys(toAirtable(T), S.at[T.id]).length : 0;
    const pn = $('#push-n');
    if (pn) { pn.hidden = !n; pn.textContent = n; }
    $$('[data-cnt]').forEach(el => {
      for (const stg of ['c1', 'c2']) for (const pos of ['system', 'optim', 'user']) {
        const c = (T[stg][pos] || []).find(x => x.id === el.dataset.cnt);
        if (c) el.textContent = fmt(resolveVars(c.text, T, stg).length) + ' ' + tr('字符', 'characters');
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
  el.innerHTML = esc(msg) + (undo ? ' <button class="tbtn" data-act="undo">' + tr('撤销', 'Undo') + '</button>' : '');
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
  $('#guidelink').hidden = S.status === 'denied';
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
