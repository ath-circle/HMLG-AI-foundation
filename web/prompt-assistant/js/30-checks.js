/* ============================================================
   Checks: reads the brace syntaxes (never rewrites them), links
   user-template slots to the Fact/Attribute whitelist, and finds the
   cross-field disagreements a person would otherwise have to spot by
   eye: prose ↔ Output Schema ↔ Validation Rules (fields and lengths).
   Also: a small line diff.
   ============================================================ */

const ALIAS = { existing_features: 'features', existing_long_description: 'long_description' };
const BUNDLE_EXCL = new Set(['features', 'long_description']);
const SLOT_KEYWORDS = new Set(['attributes', 'additional_verified_facts', 'content_plan']);
const TABLE_NAME = { pm: 'Prompt Manager', gi: 'Generation Items', bt: 'Batches' };

const stripDouble = t => String(t).replace(/\{\{[^}\n]*\}\}/g, '');
const slotsIn = t => Array.from(stripDouble(t).matchAll(/\{(\w+)\}/g), m => m[1]);
const doubleIn = t => Array.from(String(t).matchAll(/\{\{([^}\n]*)\}\}/g), m => m[1].trim());
const varsIn = t => Array.from(String(t).matchAll(/⟦([^⟧\n]+)⟧/g), m => m[1]);

function allCells(T) {
  const out = [];
  for (const stage of ['c1', 'c2']) {
    if (stage === 'c2' && T.calls === 1) continue;
    for (const pos of ['system', 'optim', 'user']) for (const cell of T[stage][pos] || []) out.push({ stage, pos, cell });
  }
  return out;
}

// How the User Template's {slots} relate to the Fact / Attribute whitelist (same rules as prompt_publish).
function slotInfo(T) {
  const slots = new Set(slotsIn(asm(T, T.c1.user, 'c1')));
  const used = new Set(), missing = [], unknown = [];
  for (const s of slots) {
    if (SLOT_KEYWORDS.has(s)) continue;
    const real = ALIAS[s] || s;
    if (!DATA.facts.includes(real)) { unknown.push(s); continue; }
    used.add(real);
    if (!T.c1.facts.includes(real)) missing.push({ slot: s, fact: real });
  }
  const bundle = slots.has('additional_verified_facts');
  const factUsed = f => used.has(f) || (bundle && !BUNDLE_EXCL.has(f));
  const attrUsed = slots.has('attributes');
  return {
    slots, missing, unknown, bundle, attrUsed, factUsed,
    unusedFacts: T.c1.facts.filter(f => !factUsed(f)),
    unusedAttrs: attrUsed ? [] : T.c1.attrs.slice(),
  };
}

// every property name and enum value in a stage's Output Schema
function schemaKeySet(T, stage) {
  const s = new Set();
  for (const n of nodesOf(T, stage)) {
    s.add(n.name);
    if (n.enum) n.enum.forEach(v => { if (typeof v === 'string') s.add(v); });
  }
  return s;
}

const missingOptions = T => ['pm', 'gi', 'bt'].filter(k => !S.opts[k].has(T.marketplace));

// is this variable something the tool can fill in?
const tokenResolves = (name, T, stage) => resolveToken(name, T, stage) != null;

/* ---------- the checks ---------- */
function runChecks(T) {
  const items = [], ok = [];
  const add = (sev, id, title, detail, loc, fix) => items.push({ sev, id, title, detail, loc, fix });
  const two = T.calls === 2;
  const stages = two ? ['c1', 'c2'] : ['c1'];
  const STAGE_NAME = { c1: two ? 'Call 1' : '单次调用', c2: 'Call 2' };
  const owner = ownerStage(T);

  if (T.retired) {
    add('info', 'retired', '这一行在 Airtable 里是停用状态',
      'Scope 指向「REMOVE — retire this prompt」，Publish 之后不会有任何版本生效。要启用，重新选一个 Scope。', { scope: true });
  }

  for (const st of stages) {
    if (!asm(T, T[st].system, st).trim()) add('error', 'empty-' + st, STAGE_NAME[st] + ' 的 System Prompt 是空的', '发布时会报「System Prompt cannot be empty」。', { stage: st, pos: 'system' });
  }

  // {{ }} : nothing fills it
  const seenDbl = new Set();
  for (const { stage, pos, cell } of allCells(T)) {
    if (!cell.enabled) continue;
    for (const name of doubleIn(cell.text)) {
      const key = name + '@' + cell.id;
      if (seenDbl.has(key)) continue;
      seenDbl.add(key);
      add('warn', 'dbl-' + cell.id + '-' + name, '{{' + name + '}} 没有任何程序会填它',
        '整个仓库里找不到处理 {{…}} 的代码，所以它会原样发给模型（模型看到的是字面的 {{' + name + '}}）。', { stage, pos, cell: cell.id },
        { act: 'resolve-dbl', label: '处理它…', name });
    }
  }

  // {x} inside System Prompt text: never filled
  for (const st of stages) {
    const lits = new Set();
    let first = null;
    for (const pos of ['system', 'optim']) {
      for (const cell of T[st][pos] || []) {
        if (!cell.enabled) continue;
        for (const s of slotsIn(resolveVars(cell.text, T, st))) { lits.add(s); if (!first) first = { stage: st, pos, cell: cell.id }; }
      }
    }
    if (lits.size) {
      add('info', 'lit-' + st, STAGE_NAME[st] + ' 的 System Prompt 里有 ' + Array.from(lits).map(s => '{' + s + '}').join('、'),
        'System Prompt 不会替换花括号，模型看到的就是字面的 {…}。如果本意是「写成这个格式」就没问题；如果以为会被填成真实数据，那是不会发生的。', first);
    }
  }

  // User Template slots <-> whitelist
  const si = slotInfo(T);
  const userLoc = { stage: 'c1', pos: 'user' };
  for (const m of si.missing) {
    add('error', 'miss-' + m.fact, 'User Template 用了 {' + m.slot + '}，但 ' + m.fact + ' 不在 Fact 白名单里',
      'Publish 时会被拒（slot 必须来自白名单）。', userLoc, { act: 'wl-add', label: '加进白名单', kind: 'facts', name: m.fact });
  }
  for (const s of si.unknown) {
    add('error', 'unk-' + s, 'User Template 里的 {' + s + '} 不是任何 Fact 的名字',
      '可用的有：真实 Fact 名、{existing_features}、{existing_long_description}、{attributes}、{additional_verified_facts}、{content_plan}。', userLoc);
  }
  if (si.unusedFacts.length) {
    add('warn', 'unused-facts', 'Fact 白名单里有 ' + si.unusedFacts.length + ' 个模板没用到：' + si.unusedFacts.join('、'),
      '它们不会被发给模型。用 {additional_verified_facts} 可以一次带上除 features / long_description 之外的全部 Fact。', { stage: 'c1', section: 'wl' },
      { act: 'wl-drop', label: '从白名单移除', kind: 'facts', names: si.unusedFacts });
  }
  if (si.unusedAttrs.length) {
    add('warn', 'unused-attrs', 'Attribute 白名单里有 ' + si.unusedAttrs.length + ' 个，但模板里没有 {attributes}',
      '它们不会被发给模型。', { stage: 'c1', section: 'wl' }, { act: 'wl-drop', label: '从白名单移除', kind: 'attrs', names: si.unusedAttrs });
  }

  // one call vs two
  if (two) {
    const c2slots = new Set(slotsIn(asm(T, T.c2.user, 'c2')));
    if (!c2slots.has('content_plan')) {
      add('error', 'no-plan', 'Call 2 的 User Template 里没有 {content_plan}', 'Call 2 拿不到 Call 1 的结果，等于没有两段式。',
        { stage: 'c2', pos: 'user' }, { act: 'add-plan', label: '补上 {content_plan}' });
    } else ok.push('Call 2 接收 Call 1 的结果（{content_plan}）');
    const stray = Array.from(c2slots).filter(s => !SLOT_KEYWORDS.has(s));
    if (stray.length) {
      add('warn', 'c2-facts', 'Call 2 的 User Template 里有 ' + stray.map(s => '{' + s + '}').join('、'),
        '两段式下 Call 2 看不到原始 Fact，这些会渲染成 (not provided)。', { stage: 'c2', pos: 'user' });
    }
  } else if (slotsIn(asm(T, T.c1.user, 'c1')).includes('content_plan')) {
    add('error', 'plan-single', '单次调用的 User Template 里不该有 {content_plan}', '没有 Call 1，就没有内容计划可填。',
      userLoc, { act: 'rm-plan', label: '删掉 {content_plan}' });
  }
  if (!two && (T.c2.system.length || T.c2.user.length)) {
    add('info', 'c2-parked', 'Call 2 的内容还在，但单次调用不会推送它', '切回「2 calls」就能找回来。', null);
  }

  // Call 2 text mentioning names that Call 1's Output Schema doesn't have
  if (two) {
    const keys = schemaKeySet(T, 'c1');
    const own = schemaKeySet(T, 'c2');
    const dangling = new Map();
    for (const cell of T.c2.system) {
      if (!cell.enabled) continue;
      for (const tok of resolveVars(cell.text, T, 'c2').match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) || []) {
        if (keys.has(tok) || own.has(tok) || DATA.facts.includes(tok) || DATA.attrs.includes(tok)) continue;
        if (!dangling.has(tok)) dangling.set(tok, cell);
      }
    }
    if (keys.size) {
      for (const [tok, cell] of dangling) {
        add('warn', 'dangle-' + tok, 'Call 2 提到了 ' + tok + '，但 Call 1 的 Output Schema 里没有这个名字',
          '可能是 Schema 里改了名、文字没跟着改。', { stage: 'c2', pos: 'system', cell: cell.id });
      }
      if (!dangling.size) ok.push('Call 2 引用的字段名都在 Call 1 的 Schema 里');
    }
  }

  // ---- fields and lengths, per stage: prose <-> Output Schema <-> Validation Rules ----
  for (const st of stages) {
    const A = analyzeStage(T, st);
    const loc = { stage: st, section: 'contract' };
    const sn = STAGE_NAME[st];
    let clean = true;
    const sc = tryJSON(schemaText(T, st));
    if (!String(T[st].schema).trim()) { /* nothing to compare */ }
    else if (!sc.ok) {
      clean = false;
      add('error', 'json-' + st, sn + ' 的 Output Schema 不是合法的 JSON', sc.err + (/⟦/.test(schemaText(T, st)) ? '（里面有没定义的变量）' : ''), { stage: st, section: 'schema' });
    }

    for (const g of A.groups) {
      const lab = g.field + ' · ' + (M_LABEL[g.metric] || g.metric);
      if (g.status === 'broken') {
        clean = false;
        add('error', 'broken-' + st + g.key, '变量「' + g.key + '」没有定义', sn + ' 里用到了它，但长度限制里没有这一项，推送出去会是字面的 ⟦…⟧。', loc);
        continue;
      }
      if (g.mismatch && g.status !== 'linked') {
        clean = false;
        const seg = [];
        if (g.p) seg.push('文字 ' + limitRange(g.p));
        if (g.s) seg.push('Schema ' + limitRange(g.s));
        if (g.v) seg.push('校验 ' + limitRange(g.v) + (g.v.occ.every(o => o.sup) ? '' : '（代码不认）'));
        if (g.L) seg.push('变量 ' + limitRange(g.L));
        add('warn', 'mm-' + st + g.key, sn + ' · ' + lab + ' 写得不一样', seg.join(' / '), loc, { act: 'link-open', label: '联动…', stage: st, key: g.key });
      } else if (g.status === 'partial') {
        clean = false;
        add('info', 'part-' + st + g.key, sn + ' · ' + lab + ' 还有 ' + g.nLit + ' 处是写死的数字', '其它地方已经是变量了，这几处改了数字不会跟着变。', loc, { act: 'link-open', label: '联动…', stage: st, key: g.key });
      }
    }
    for (const b of A.beyond) {
      clean = false;
      add('warn', 'bey-' + st + b.field, sn + ' · ' + b.field + ' 的「偏好范围」超出了它自己的硬范围', '偏好 ' + b.target.map(x => (x == null ? '?' : x)).join('–') + '，硬范围 ' + b.hard.map(x => (x == null ? '?' : x)).join('–') + '。', loc);
    }
    const cand = A.groups.filter(g => g.status === 'candidate' && !g.mismatch);
    if (cand.length) {
      add('info', 'cand-' + st, sn + '：有 ' + cand.length + ' 项长度 / 条数在多个地方各写了一遍', '它们现在一致，但改一处就会对不上。可以变成变量，只改一处。', loc, { act: 'link-open', label: '联动…', stage: st });
    }

    // prose lists of field names / enum values vs the schema
    const props = listProposals(T, st).filter(p => !p.cell.text.includes(p.token));
    if (props.length) {
      add('info', 'lists-' + st, sn + '：System Prompt 里有 ' + props.length + ' 个字段 / 枚举清单，和 Schema 完全一致', '可以让它们跟着 Schema 走：Schema 里加一个枚举值、改一个字段名，文字里的清单自动更新。', { stage: st, section: 'contract' }, { act: 'link-open', label: '联动…', stage: st });
    }
    for (const mm of listMismatches(T, st)) {
      clean = false;
      add('warn', 'lm-' + mm.cell.id + mm.cand.path, sn + ' · 「' + (mm.cell.title || '无标题') + '」里的清单和 Schema 对不上',
        mm.cand.path + '：' + (mm.missing.length ? '文字里缺 ' + mm.missing.join('、') : '') + (mm.missing.length && mm.extra.length ? '；' : '') + (mm.extra.length ? '文字里多了 ' + mm.extra.join('、') : '') + '。',
        { stage: st, pos: 'system', cell: mm.cell.id },
        { act: 'sync-fields', label: mm.extra.length && mm.missing.length ? '两边对齐' : mm.extra.length ? '补进 Output Schema' : '补进这一格的清单', stage: st, cellId: mm.cell.id });
    }
    // a new cell that lists fields the Output Schema does not know yet
    for (const p of proposeFields(T, st)) {
      clean = false;
      add('warn', 'prop-' + p.cell.id, sn + ' · 「' + p.cell.title + '」像是在新增字段 ' + p.name,
        '这一格列了 ' + p.children.join('、') + '，但 Output Schema 里还没有「' + p.name + '」。', { stage: st, pos: 'system', cell: p.cell.id },
        { act: 'propose-apply', label: '新增字段 ' + p.name, stage: st, cellId: p.cell.id });
    }

    // fields without a cell / cells pointing at a missing field
    const top = topNodes(A.nodes);
    const hasHeadings = T[st].system.some(c => c.title);   // a chat-style prompt without # sections cannot be matched to fields
    for (const n of hasHeadings ? top : []) {
      if (!T[st].system.some(c => boundNode(c, A.nodes) === n)) {
        if (st === owner) {
          clean = false;
          add('warn', 'nocell-' + st + n.path, sn + ' · 字段 ' + n.name + ' 在 System Prompt 里没有对应的格子', '模型要输出它，但没有任何一格在讲它该怎么写。', { stage: st, section: 'contract' }, { act: 'field-scaffold', label: '新建格子', stage: st, path: n.path });
        }
      }
    }
    for (const c of T[st].system) {
      if (c.field && c.field !== '-' && !A.nodes.some(n => n.path === c.field)) {
        clean = false;
        add('warn', 'badbind-' + c.id, '格子「' + (c.title || '无标题') + '」对应的字段 ' + c.field + ' 不在 Output Schema 里', '字段被删了或改了名。', { stage: st, pos: 'system', cell: c.id });
      }
    }

    // validation (only where it applies)
    if (st === owner) {
      const vi = A.validation;
      if (vi.bad) { clean = false; add('error', 'val-bad', 'Validation Rules 不是合法的 JSON', vi.err, { stage: st, section: 'validation' }); }
      else if (vi.schemaLike) {
        clean = false;
        add('warn', 'val-schema', 'Validation Rules 里贴的是一份 JSON Schema，不是校验规则',
          '校验代码把里面的 type / properties / required… 当成字段名，找不到任何规则，所以实际上没有长度校验。', { stage: st, section: 'validation' });
      } else {
        if (vi.unknownTop.length) { clean = false; add('warn', 'val-unk', 'Validation Rules 里有不认识的字段：' + vi.unknownTop.join('、'), '它们不在 Output Schema 里，会被忽略。', { stage: st, section: 'validation' }); }
        if (vi.ignored.length || vi.unknownInner.length) {
          clean = false;
          const n = vi.ignored.length + vi.unknownInner.length;
          add('warn', 'val-ign', 'Validation Rules 里有 ' + n + ' 个键，代码不认识，写了也不会生效', vi.ignored.concat(vi.unknownInner).join('、'), { stage: st, section: 'validation' });
        }
      }
      if (vi.empty && two) add('info', 'val-empty', '没有设置 Validation Rules', '生成结果不会做字数 / 条数校验。', { stage: st, section: 'validation' });
    }
    if (clean && A.nodes.length) ok.push(sn + '：字段与长度三处没有冲突');
  }

  // Call 1's output fields vs what Call 2's System Prompt uses
  if (two) {
    const ci = crossInfo(T);
    if (ci) {
      if (ci.unused.length) {
        add('info', 'cross-unused', 'Call 1 输出了 ' + ci.unused.length + ' 个字段，Call 2 的 System Prompt 没有用到：' + ci.unused.slice(0, 5).map(r => r.node.path).join('、') + (ci.unused.length > 5 ? ' 等' : ''),
          'Call 2 只靠 Call 1 的输出拿内容。生成了却没人用，要么是浪费，要么是 Call 2 漏写了怎么用它。', { stage: 'c2', section: 'contract' }, { act: 'cross-ref-open', label: '让 Call 2 引用…' });
      }
      if (ci.nPlain) {
        add('info', 'cross-plain', 'Call 2 里有 ' + ci.nPlain + ' 处直接写了 Call 1 的字段名（普通文字）',
          '换成 ⟦in:…⟧ 后，Call 1 里改名 / 删除这个字段，Call 2 会跟着变，不会悬空。', { stage: 'c2', section: 'contract' }, { act: 'cross-link-all', label: '全部联动' });
      } else if (ci.rows.some(r => r.toks)) ok.push('Call 2 引用 Call 1 的字段都是联动的（⟦in:…⟧）');
    }
  }

  // shared blocks this prompt uses
  const seenBlocks = new Set();
  let nBlocks = 0, blockBad = false;
  for (const { stage, pos, cell } of allCells(T)) {
    for (const t of blockTokensIn(cell.text)) {
      const b = blockByName(t.name);
      if (!b || seenBlocks.has(b.id)) continue;
      seenBlocks.add(b.id); nBlocks++;
      for (const p of blockProblems(b)) {
        blockBad = true;
        add(p.sev, 'blk-' + b.id + p.text.length, '共享块 ' + b.name + '：' + (p.sev === 'error' ? '有问题' : '要留意'), p.text, { stage, pos, cell: cell.id });
      }
    }
  }
  if (nBlocks && !blockBad) ok.push('共享块 ' + nBlocks + ' 个，都能正常渲染');

  // variables nobody defines (prose)
  const unk = new Map();
  for (const { stage, pos, cell } of allCells(T)) for (const v of varsIn(cell.text)) if (!tokenResolves(v, T, stage)) { if (!unk.has(v)) unk.set(v, { stage, pos, cell }); }
  for (const [v, w] of unk) {
    if (v.charAt(0) === '@') add('error', 'var-' + v, '共享块 ⟦' + v + '⟧ 找不到，或这个 prompt 不在它的范围里', '拼装时不会被替换，会原样发出。可能共享块被删了，或这个 prompt 不属于它的 marketplace / 分组。', { stage: w.stage, pos: w.pos, cell: w.cell.id });
    else add('warn', 'var-' + v, '变量 ⟦' + v + '⟧ 没有定义', '拼装时不会被替换，会原样发出。多半是对应的字段被删了或改了名。', { stage: w.stage, pos: w.pos, cell: w.cell.id });
  }

  // scope collisions
  for (const c of scopeConflicts(T)) {
    add('error', 'scope-' + c.U.id, 'Scope 和「' + c.U.name + '」重叠', '同一个 marketplace 下，' + c.shared.join('、') + ' 已经被它占用，Publish 会冲突。', { scope: true });
  }
  if (!scopeConflicts(T).length && !T.retired) ok.push('Scope 没有和同一 marketplace 的其它模板重叠');

  // marketplace naming + Airtable options
  if (!isProd(T.marketplace) && !new RegExp('^' + escRe(T.base) + '-[A-Za-z0-9._-]+$').test(T.marketplace)) {
    add('warn', 'name', '测试 marketplace 名「' + T.marketplace + '」不符合「' + T.base + '-后缀」的写法', '统一的命名能让测试名一眼看出是谁的测试。', null);
  }
  const miss = missingOptions(T);
  if (miss.length) {
    add('info', 'opts', 'Airtable 里还没有 Marketplace 选项「' + T.marketplace + '」',
      '缺在：' + miss.map(k => TABLE_NAME[k]).join('、') + '。推送时会自动创建。', null);
  } else ok.push('Marketplace 选项在 3 张 Airtable 表里都已存在');

  const off = allCells(T).filter(x => !x.cell.enabled).length;
  if (off) add('info', 'off', off + ' 个格子处于停用状态', '停用的格子不会出现在推送的内容里。', null);

  const rank = { error: 0, warn: 1, info: 2 };
  items.sort((a, b) => rank[a.sev] - rank[b.sev]);
  return { items, ok, err: items.filter(i => i.sev === 'error').length, warn: items.filter(i => i.sev === 'warn').length, info: items.filter(i => i.sev === 'info').length };
}

/* ---------- line diff (LCS) ---------- */
function diffLines(aText, bText) {
  const a = String(aText).split('\n'), b = String(bText).split('\n');
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ t: ' ', s: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ t: '-', s: a[i++] });
    else out.push({ t: '+', s: b[j++] });
  }
  while (i < n) out.push({ t: '-', s: a[i++] });
  while (j < m) out.push({ t: '+', s: b[j++] });
  return out;
}
const diffStat = d => ({ add: d.filter(x => x.t === '+').length, del: d.filter(x => x.t === '-').length });
