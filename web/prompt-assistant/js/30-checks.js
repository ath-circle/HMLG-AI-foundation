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
const TABLE_NAME = { gi: 'Generation Items' };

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

// The places in the Call 1 User Template that need one of these Facts: a {slot} the template fills from it.
// A Fact with such a slot cannot leave the whitelist (publish rejects the template). `shared`: the slot sits in a shared
// block, which is not edited from here.
function factSlotUses(T, facts) {
  const out = [], seen = new Set();
  for (const cell of (T.c1.user || [])) {
    if (!cell.enabled) continue;
    const own = new Set(slotsIn(cell.text));
    for (const s of slotsIn(expandBlocksRaw(cell.text))) {
      const fact = ALIAS[s] || s;
      if (SLOT_KEYWORDS.has(s) || !facts.includes(fact) || seen.has(cell.id + '|' + s)) continue;
      seen.add(cell.id + '|' + s);
      out.push({ fact, slot: s, cell, shared: !own.has(s) });
    }
  }
  return out;
}
// the text of a cell without one {slot}: its own line goes, a slot inside a sentence is just cut out
function dropSlotFromText(text, slot) {
  const tok = escRe('{' + slot + '}');
  return String(text).replace(new RegExp('^[ \t]*' + tok + '[ \t]*\n?(?:[ \t]*\n)?', 'gm'), '').replace(new RegExp(tok, 'g'), '');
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

// The prompt rows take any Marketplace name; only Generation Items (still Airtable) has a list of options a batch needs.
const missingOptions = T => (S.opts.gi.has(T.marketplace) ? [] : ['gi']);

// is this variable something the tool can fill in?
const tokenResolves = (name, T, stage) => resolveToken(name, T, stage) != null;

/* ---------- the checks ---------- */
function runChecks(T) {
  const items = [], ok = [];
  const add = (sev, id, title, detail, loc, fix, fix2) => items.push({ sev, id, title, detail, loc, fix, fix2 });
  const two = T.calls === 2;
  const stages = two ? ['c1', 'c2'] : ['c1'];
  const STAGE_NAME = { c1: two ? 'Call 1' : tr('单次调用', 'Single call'), c2: 'Call 2' };
  const owner = ownerStage(T);
  // length values a shared block needs and this prompt lacks, that another prompt using the block has
  const seedFix = { act: 'seed-limits', label: tr('从共享块带上长度值', 'Bring in the length values of the shared block') };
  const canSeed = blocksOf(T).some(b => limitsToSeed(T, b).add.length > 0);

  if (T.retired) {
    add('info', 'retired', tr('这一行在 Airtable 里是停用状态', 'This row is retired in Airtable'),
      tr('Scope 指向「REMOVE — retire this prompt」，Publish 之后不会有任何版本生效。要启用，重新选一个 Scope。', 'Its Scope points at "REMOVE — retire this prompt", so no version takes effect after Publish. To bring it back, pick a Scope again.'), { scope: true });
  }

  for (const st of stages) {
    if (!asm(T, T[st].system, st).trim()) add('error', 'empty-' + st, STAGE_NAME[st] + tr(' 的 System Prompt 是空的', ': the System Prompt is empty'), tr('发布时会报「System Prompt cannot be empty」。', 'Publishing will fail with "System Prompt cannot be empty".'), { stage: st, pos: 'system' });
  }

  // {{ }} : nothing fills it
  const seenDbl = new Set();
  for (const { stage, pos, cell } of allCells(T)) {
    if (!cell.enabled) continue;
    for (const name of doubleIn(cell.text)) {
      const key = name + '@' + cell.id;
      if (seenDbl.has(key)) continue;
      seenDbl.add(key);
      add('warn', 'dbl-' + cell.id + '-' + name, '{{' + name + '}}' + tr(' 没有任何程序会填它', ' is not filled in by anything'),
        tr('整个仓库里找不到处理 {{…}} 的代码，所以它会原样发给模型（模型看到的是字面的 {{' + name + '}}）。', 'Nothing in the whole codebase handles {{…}}, so it goes to the model as it is (the model sees a literal {{' + name + '}}).'), { stage, pos, cell: cell.id },
        { act: 'resolve-dbl', label: tr('处理它…', 'Deal with it…'), name });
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
      add('info', 'lit-' + st, STAGE_NAME[st] + tr(' 的 System Prompt 里有 ', ': the System Prompt has ') + Array.from(lits).map(s => '{' + s + '}').join(tr('、', ', ')),
        tr('System Prompt 不会替换花括号，模型看到的就是字面的 {…}。如果本意是「写成这个格式」就没问题；如果以为会被填成真实数据，那是不会发生的。', 'A System Prompt does not fill in curly braces; the model sees a literal {…}. That is fine if you meant "write it in this format"; if you expected real data to be filled in, that will not happen.'), first);
    }
  }

  // User Template slots <-> whitelist
  const si = slotInfo(T);
  const userLoc = { stage: 'c1', pos: 'user' };
  for (const m of si.missing) {
    add('error', 'miss-' + m.fact, tr('User Template 用了 {' + m.slot + '}，但 ' + m.fact + ' 不在 Fact 白名单里', 'The User Template uses {' + m.slot + '}, but ' + m.fact + ' is not in the Fact whitelist'),
      tr('Publish 时会被拒（slot 必须来自白名单）。', 'Publish will reject it (a slot must come from the whitelist).'), userLoc, { act: 'wl-add', label: tr('加进白名单', 'Add to whitelist'), kind: 'facts', name: m.fact },
      factSlotUses(T, [m.fact]).some(u => !u.shared) ? { act: 'slot-drop', label: tr('把 {' + m.slot + '} 从模板里删掉', 'Take {' + m.slot + '} out of the template'), fact: m.fact } : null);
  }
  for (const s of si.unknown) {
    add('error', 'unk-' + s, tr('User Template 里的 {' + s + '} 不是任何 Fact 的名字', '{' + s + '} in the User Template is not the name of any Fact'),
      tr('可用的有：真实 Fact 名、{existing_features}、{existing_long_description}、{attributes}、{additional_verified_facts}、{content_plan}。', 'What you can use: a real Fact name, {existing_features}, {existing_long_description}, {attributes}, {additional_verified_facts}, {content_plan}.'), userLoc);
  }
  if (si.unusedFacts.length) {
    add('warn', 'unused-facts', tr('Fact 白名单里有 ' + si.unusedFacts.length + ' 个模板没用到：' + si.unusedFacts.join('、'), 'The Fact whitelist has ' + si.unusedFacts.length + ' ' + plural(si.unusedFacts.length, 'Fact', 'Facts') + ' the template does not use: ' + si.unusedFacts.join(', ')),
      tr('它们不会被发给模型。用 {additional_verified_facts} 可以一次带上除 features / long_description 之外的全部 Fact。', 'They are not sent to the model. {additional_verified_facts} brings in every Fact except features / long_description in one go.'), { stage: 'c1', section: 'wl' },
      { act: 'wl-drop', label: tr('从白名单移除', 'Remove from whitelist'), kind: 'facts', names: si.unusedFacts });
  }
  if (si.unusedAttrs.length) {
    add('warn', 'unused-attrs', tr('Attribute 白名单里有 ' + si.unusedAttrs.length + ' 个，但模板里没有 {attributes}', 'The Attribute whitelist has ' + si.unusedAttrs.length + ' ' + plural(si.unusedAttrs.length, 'Attribute', 'Attributes') + ', but the template has no {attributes}'),
      tr('它们不会被发给模型。', 'They are not sent to the model.'), { stage: 'c1', section: 'wl' }, { act: 'wl-drop', label: tr('从白名单移除', 'Remove from whitelist'), kind: 'attrs', names: si.unusedAttrs });
  }

  // Required Any Of: a Fact the prompt does not receive can never have a value
  const reqMiss = T.c1.reqAny.filter(n => !T.c1.facts.includes(n));
  if (reqMiss.length) {
    const every = reqMiss.length === T.c1.reqAny.length;
    add(every ? 'error' : 'warn', 'req-miss', tr('Required Any Of 里的 ' + reqMiss.join('、') + ' 不在 Fact 白名单里', 'Required Any Of lists ' + reqMiss.join(', ') + ', which ' + (reqMiss.length === 1 ? 'is' : 'are') + ' not in the Fact whitelist'),
      every ? tr('这里一项都拿不到值，每个产品都会被当成信息不足（Missing Info），AI 一次也不会调用。', 'None of them can ever have a value, so every product would count as missing information and the AI would never be called.')
        : tr('它们永远没有值，等于没写；要求至少一项有值时只剩其余的在起作用。', 'They can never have a value, so they count for nothing; only the others decide whether the AI is called.'),
      { stage: 'c1', section: 'wl' }, { act: 'wl-drop', label: tr('从 Required Any Of 移除', 'Remove from Required Any Of'), kind: 'req', names: reqMiss });
  }

  // one call vs two
  if (two) {
    const c2slots = new Set(slotsIn(asm(T, T.c2.user, 'c2')));
    if (!c2slots.has('content_plan')) {
      add('error', 'no-plan', tr('Call 2 的 User Template 里没有 {content_plan}', 'The Call 2 User Template has no {content_plan}'), tr('Call 2 拿不到 Call 1 的结果，等于没有两段式。', 'Call 2 cannot get Call 1\'s result, so the two calls are pointless.'),
        { stage: 'c2', pos: 'user' }, { act: 'add-plan', label: tr('补上 {content_plan}', 'Add {content_plan}') });
    } else ok.push(tr('Call 2 接收 Call 1 的结果（{content_plan}）', 'Call 2 receives Call 1\'s result ({content_plan})'));
    const stray = Array.from(c2slots).filter(s => !SLOT_KEYWORDS.has(s));
    if (stray.length) {
      add('warn', 'c2-facts', tr('Call 2 的 User Template 里有 ', 'The Call 2 User Template has ') + stray.map(s => '{' + s + '}').join(tr('、', ', ')),
        tr('两段式下 Call 2 看不到原始 Fact，这些会渲染成 (not provided)。', 'In a two-call prompt Call 2 cannot see the raw Facts, so these render as (not provided).'), { stage: 'c2', pos: 'user' });
    }
  } else if (slotsIn(asm(T, T.c1.user, 'c1')).includes('content_plan')) {
    add('error', 'plan-single', tr('单次调用的 User Template 里不该有 {content_plan}', 'A single-call User Template should not have {content_plan}'), tr('没有 Call 1，就没有内容计划可填。', 'Without Call 1 there is no content plan to fill in.'),
      userLoc, { act: 'rm-plan', label: tr('删掉 {content_plan}', 'Remove {content_plan}') });
  }
  if (!two && (T.c2.system.length || T.c2.user.length)) {
    add('info', 'c2-parked', tr('Call 2 的内容还在，但单次调用不会推送它', 'Call 2\'s content is still here, but a single-call prompt does not push it'), tr('切回「2 calls」就能找回来。', 'Switch back to "2 calls" to get it back.'), null);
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
        add('warn', 'dangle-' + tok, tr('Call 2 提到了 ' + tok + '，但 Call 1 的 Output Schema 里没有这个名字', 'Call 2 mentions ' + tok + ', but Call 1\'s Output Schema has no such name'),
          tr('可能是 Schema 里改了名、文字没跟着改。', 'Maybe it was renamed in the Schema and the text did not follow.'), { stage: 'c2', pos: 'system', cell: cell.id });
      }
      if (!dangling.size) ok.push(tr('Call 2 引用的字段名都在 Call 1 的 Schema 里', 'Every field name Call 2 mentions is in Call 1\'s Schema'));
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
      add('error', 'json-' + st, sn + tr(' 的 Output Schema 不是合法的 JSON', ': the Output Schema is not valid JSON'), sc.err + (/⟦/.test(schemaText(T, st)) ? tr('（里面有没定义的变量）', ' (it has a variable that is not defined)') : ''), { stage: st, section: 'schema' });
    }

    for (const g of A.groups) {
      const lab = g.field + ' · ' + (M_LABEL[g.metric] || g.metric);
      if (g.status === 'broken') {
        clean = false;
        add('error', 'broken-' + st + g.key, tr('变量「' + g.key + '」没有定义', 'The variable "' + g.key + '" is not defined'), sn + tr(' 里用到了它，但长度限制里没有这一项，推送出去会是字面的 ⟦…⟧。', ' uses it, but the lengths have no such item, so it would go out as a literal ⟦…⟧.'), loc, canSeed ? seedFix : undefined);
        continue;
      }
      if (g.mismatch && g.status !== 'linked') {
        clean = false;
        const seg = [];
        if (g.p) seg.push(tr('文字 ', 'Text ') + limitRange(g.p));
        if (g.s) seg.push('Schema ' + limitRange(g.s));
        if (g.v) seg.push(tr('校验 ', 'Validation ') + limitRange(g.v) + (g.v.occ.every(o => o.sup) ? '' : tr('（代码不认）', ' (the code ignores it)')));
        if (g.L) seg.push(tr('变量 ', 'Variable ') + limitRange(g.L));
        add('warn', 'mm-' + st + g.key, sn + ' · ' + lab + tr(' 写得不一样', ' is written differently'), seg.join(' / '), loc, { act: 'link-open', label: tr('联动…', 'Link…'), stage: st, key: g.key });
      } else if (g.status === 'partial') {
        clean = false;
        add('info', 'part-' + st + g.key, sn + ' · ' + lab + tr(' 还有 ' + g.nLit + ' 处是写死的数字', ' still has ' + g.nLit + ' hard-coded ' + plural(g.nLit, 'number', 'numbers')), tr('其它地方已经是变量了，这几处改了数字不会跟着变。', 'The other places are variables already; changing the number in these will not carry over.'), loc, { act: 'link-open', label: tr('联动…', 'Link…'), stage: st, key: g.key });
      }
    }
    for (const b of A.beyond) {
      clean = false;
      add('warn', 'bey-' + st + b.field, sn + ' · ' + b.field + tr(' 的「偏好范围」超出了它自己的硬范围', '\'s preferred range goes beyond its own hard range'), tr('偏好 ', 'Preferred ') + b.target.map(x => (x == null ? '?' : x)).join('–') + tr('，硬范围 ', ', hard range ') + b.hard.map(x => (x == null ? '?' : x)).join('–') + tr('。', '.'), loc);
    }
    const cand = A.groups.filter(g => g.status === 'candidate' && !g.mismatch);
    if (cand.length) {
      add('info', 'cand-' + st, sn + tr('：有 ' + cand.length + ' 项长度 / 条数在多个地方各写了一遍', ': ' + cand.length + ' ' + plural(cand.length, 'length / count is', 'lengths / counts are') + ' written out in several places'), tr('它们现在一致，但改一处就会对不上。可以变成变量，只改一处。', 'They agree now, but changing one would break that. Make them a variable and change it in one place.'), loc, { act: 'link-open', label: tr('联动…', 'Link…'), stage: st });
    }

    // prose lists of field names / enum values vs the schema
    const props = listProposals(T, st).filter(p => !p.cell.text.includes(p.token));
    if (props.length) {
      add('info', 'lists-' + st, sn + tr('：System Prompt 里有 ' + props.length + ' 个字段 / 枚举清单，和 Schema 完全一致', ': the System Prompt has ' + props.length + ' ' + plural(props.length, 'field / enum list', 'field / enum lists') + ' identical to the Schema'), tr('可以让它们跟着 Schema 走：Schema 里加一个枚举值、改一个字段名，文字里的清单自动更新。', 'They can follow the Schema: add an enum value or rename a field there and the lists in the text update by themselves.'), { stage: st, section: 'contract' }, { act: 'link-open', label: tr('联动…', 'Link…'), stage: st });
    }
    for (const mm of listMismatches(T, st)) {
      clean = false;
      add('warn', 'lm-' + mm.cell.id + mm.cand.path, sn + tr(' · 「' + (mm.cell.title || '无标题') + '」里的清单和 Schema 对不上', ' · the list in "' + (mm.cell.title || 'untitled') + '" does not match the Schema'),
        mm.cand.path + tr('：', ': ') + (mm.missing.length ? tr('文字里缺 ', 'missing from the text: ') + mm.missing.join(tr('、', ', ')) : '') + (mm.missing.length && mm.extra.length ? tr('；', '; ') : '') + (mm.extra.length ? tr('文字里多了 ', 'extra in the text: ') + mm.extra.join(tr('、', ', ')) : '') + tr('。', '.'),
        { stage: st, pos: 'system', cell: mm.cell.id },
        { act: 'sync-fields', label: mm.extra.length && mm.missing.length ? tr('两边对齐', 'Align both sides') : mm.extra.length ? tr('补进 Output Schema', 'Add to the Output Schema') : tr('补进这一格的清单', 'Add to this cell\'s list'), stage: st, cellId: mm.cell.id });
    }
    // a new cell that lists fields the Output Schema does not know yet
    for (const p of proposeFields(T, st)) {
      clean = false;
      add('warn', 'prop-' + p.cell.id, sn + tr(' · 「' + p.cell.title + '」像是在新增字段 ' + p.name, ' · "' + p.cell.title + '" looks like it adds the field ' + p.name),
        tr('这一格列了 ' + p.children.join('、') + '，但 Output Schema 里还没有「' + p.name + '」。', 'This cell lists ' + p.children.join(', ') + ', but the Output Schema does not have "' + p.name + '" yet.'), { stage: st, pos: 'system', cell: p.cell.id },
        { act: 'propose-apply', label: tr('新增字段 ', 'Add the field ') + p.name, stage: st, cellId: p.cell.id });
    }

    // fields without a cell / cells pointing at a missing field
    const top = topNodes(A.nodes);
    const hasHeadings = T[st].system.some(c => c.title);   // a chat-style prompt without # sections cannot be matched to fields
    for (const n of hasHeadings ? top : []) {
      if (!T[st].system.some(c => boundNode(c, A.nodes) === n)) {
        if (st === owner) {
          clean = false;
          add('warn', 'nocell-' + st + n.path, sn + tr(' · 字段 ' + n.name + ' 在 System Prompt 里没有对应的格子', ' · the field ' + n.name + ' has no cell in the System Prompt'), tr('模型要输出它，但没有任何一格在讲它该怎么写。', 'The model has to output it, but no cell says how to write it.'), { stage: st, section: 'contract' }, { act: 'field-scaffold', label: tr('新建格子', 'Create the cell'), stage: st, path: n.path });
        }
      }
    }
    for (const c of T[st].system) {
      if (c.field && c.field !== '-' && !A.nodes.some(n => n.path === c.field)) {
        clean = false;
        add('warn', 'badbind-' + c.id, tr('格子「' + (c.title || '无标题') + '」对应的字段 ' + c.field + ' 不在 Output Schema 里', 'The field ' + c.field + ' that the cell "' + (c.title || 'untitled') + '" belongs to is not in the Output Schema'), tr('字段被删了或改了名。', 'The field was deleted or renamed.'), { stage: st, pos: 'system', cell: c.id });
      }
    }

    // validation (only where it applies)
    if (st === owner) {
      const vi = A.validation;
      if (vi.bad) { clean = false; add('error', 'val-bad', tr('Validation Rules 不是合法的 JSON', 'Validation Rules is not valid JSON'), vi.err, { stage: st, section: 'validation' }); }
      else if (vi.schemaLike) {
        clean = false;
        add('warn', 'val-schema', tr('Validation Rules 里贴的是一份 JSON Schema，不是校验规则', 'Validation Rules holds a JSON Schema, not validation rules'),
          tr('校验代码把里面的 type / properties / required… 当成字段名，找不到任何规则，所以实际上没有长度校验。', 'The validator takes type / properties / required… for field names and finds no rules, so there is effectively no length validation.'), { stage: st, section: 'validation' });
      } else {
        if (vi.unknownTop.length) { clean = false; add('warn', 'val-unk', tr('Validation Rules 里有不认识的字段：', 'Validation Rules has fields it does not know: ') + vi.unknownTop.join(tr('、', ', ')), tr('它们不在 Output Schema 里，会被忽略。', 'They are not in the Output Schema and will be ignored.'), { stage: st, section: 'validation' }); }
        if (vi.ignored.length || vi.unknownInner.length) {
          clean = false;
          const n = vi.ignored.length + vi.unknownInner.length;
          add('warn', 'val-ign', tr('Validation Rules 里有 ' + n + ' 个键，代码不认识，写了也不会生效', 'Validation Rules has ' + n + ' ' + plural(n, 'key', 'keys') + ' the code does not recognise; they have no effect'), vi.ignored.concat(vi.unknownInner).join(tr('、', ', ')), { stage: st, section: 'validation' });
        }
      }
      if (vi.empty && two) add('info', 'val-empty', tr('没有设置 Validation Rules', 'No Validation Rules set'), tr('生成结果不会做字数 / 条数校验。', 'The output will not be checked for length / count.'), { stage: st, section: 'validation' });
    }
    if (clean && A.nodes.length) ok.push(sn + tr('：字段与长度三处没有冲突', ': fields and lengths agree in all three places'));
  }

  // Call 1's output fields vs what Call 2's System Prompt uses
  if (two) {
    const ci = crossInfo(T);
    if (ci) {
      if (ci.unused.length) {
        add('info', 'cross-unused', tr('Call 1 输出了 ' + ci.unused.length + ' 个字段，Call 2 的 System Prompt 没有用到：' + ci.unused.slice(0, 5).map(r => r.node.path).join('、') + (ci.unused.length > 5 ? ' 等' : ''), 'Call 1 outputs ' + ci.unused.length + ' ' + plural(ci.unused.length, 'field', 'fields') + ' that the Call 2 System Prompt does not use: ' + ci.unused.slice(0, 5).map(r => r.node.path).join(', ') + (ci.unused.length > 5 ? ', …' : '')),
          tr('Call 2 只靠 Call 1 的输出拿内容。生成了却没人用，要么是浪费，要么是 Call 2 漏写了怎么用它。', 'Call 2 gets its content only from Call 1\'s output. Generated but unused is either a waste or Call 2 forgot to say how to use it.'), { stage: 'c2', section: 'contract' }, { act: 'cross-ref-open', label: tr('让 Call 2 引用…', 'Make Call 2 use them…') });
      }
      if (ci.nPlain) {
        add('info', 'cross-plain', tr('Call 2 里有 ' + ci.nPlain + ' 处直接写了 Call 1 的字段名（普通文字）', 'Call 2 writes Call 1 field names directly in ' + ci.nPlain + ' ' + plural(ci.nPlain, 'place', 'places') + ' (plain text)'),
          tr('换成 ⟦in:…⟧ 后，Call 1 里改名 / 删除这个字段，Call 2 会跟着变，不会悬空。', 'Switch them to ⟦in:…⟧ and renaming / deleting the field in Call 1 carries over to Call 2; nothing dangles.'), { stage: 'c2', section: 'contract' }, { act: 'cross-link-all', label: tr('全部联动', 'Link all') });
      } else if (ci.rows.some(r => r.toks)) ok.push(tr('Call 2 引用 Call 1 的字段都是联动的（⟦in:…⟧）', 'Everything Call 2 takes from Call 1 is linked (⟦in:…⟧)'));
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
        add(p.sev, 'blk-' + b.id + p.text.length, tr('共享块 ' + b.name + '：' + (p.sev === 'error' ? '有问题' : '要留意'), 'Shared block ' + b.name + ': ' + (p.sev === 'error' ? 'has a problem' : 'needs attention')), p.text, { stage, pos, cell: cell.id }, /⟦limit:/.test(p.text) && limitsToSeed(T, b).add.length ? seedFix : undefined);
      }
    }
  }
  if (nBlocks && !blockBad) ok.push(tr('共享块 ' + nBlocks + ' 个，都能正常渲染', nBlocks + ' shared ' + plural(nBlocks, 'block', 'blocks') + ', all render fine'));

  // variables nobody defines (prose)
  const unk = new Map();
  for (const { stage, pos, cell } of allCells(T)) for (const v of varsIn(cell.text)) if (!tokenResolves(v, T, stage)) { if (!unk.has(v)) unk.set(v, { stage, pos, cell }); }
  for (const [v, w] of unk) {
    if (v.charAt(0) === '@') add('error', 'var-' + v, tr('共享块 ⟦' + v + '⟧ 找不到，或这个 prompt 不在它的范围里', 'Shared block ⟦' + v + '⟧ not found, or this prompt is outside its scope'), tr('拼装时不会被替换，会原样发出。可能共享块被删了，或这个 prompt 不属于它的 marketplace / 分组。', 'It is not replaced when assembling and goes out as it is. The block may have been deleted, or this prompt is not in its marketplace / group.'), { stage: w.stage, pos: w.pos, cell: w.cell.id });
    else add('warn', 'var-' + v, tr('变量 ⟦' + v + '⟧ 没有定义', 'The variable ⟦' + v + '⟧ is not defined'), tr('拼装时不会被替换，会原样发出。多半是对应的字段被删了或改了名。', 'It is not replaced when assembling and goes out as it is. Most likely the field was deleted or renamed.'), { stage: w.stage, pos: w.pos, cell: w.cell.id });
  }

  // scope collisions
  for (const c of scopeConflicts(T)) {
    add('error', 'scope-' + c.U.id, tr('Scope 和「' + c.U.name + '」重叠', 'Scope overlaps with "' + c.U.name + '"'), tr('同一个 marketplace 下，' + c.shared.join('、') + ' 已经被它占用，Publish 会冲突。', 'Under the same marketplace, ' + c.shared.join(', ') + ' is already taken by it; Publish would conflict.'), { scope: true });
  }
  if (!scopeConflicts(T).length && !T.retired) ok.push(tr('Scope 没有和同一 marketplace 的其它模板重叠', 'Scope does not overlap with the other prompts of the same marketplace'));

  // marketplace naming + Airtable options
  if (!isProd(T.marketplace) && !new RegExp('^' + escRe(T.base) + '-[A-Za-z0-9._-]+$').test(T.marketplace)) {
    add('warn', 'name', tr('测试 marketplace 名「' + T.marketplace + '」不符合「' + T.base + '-后缀」的写法', 'The test marketplace name "' + T.marketplace + '" does not follow the "' + T.base + '-suffix" pattern'), tr('统一的命名能让测试名一眼看出是谁的测试。', 'A common naming pattern shows at a glance whose test it is.'), null);
  }
  const miss = missingOptions(T);
  if (miss.length) {
    add('info', 'opts', tr('Generation Items 里还没有 Marketplace 选项「' + T.marketplace + '」', 'Generation Items does not have the Marketplace option "' + T.marketplace + '" yet'),
      tr('用这个名字开 batch 之前，要先在 Airtable 的 Generation Items 里加上这个选项（推送时可以勾选自动创建）。', 'Before a batch can start under this name, the option has to exist in the Airtable Generation Items (a push can create it if you tick the box).'), null);
  } else ok.push(tr('Marketplace 选项在 Generation Items 里已存在', 'The Marketplace option exists in Generation Items'));

  const off = allCells(T).filter(x => !x.cell.enabled).length;
  if (off) add('info', 'off', tr(off + ' 个格子处于停用状态', off + ' ' + plural(off, 'cell is', 'cells are') + ' turned off'), tr('停用的格子不会出现在推送的内容里。', 'Cells that are turned off are left out of the push.'), null);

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
