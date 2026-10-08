/* ============================================================
   Structural edits to an Output Schema that keep everything else in step:
   rename / add / remove a field, change "required". The System Prompt's
   variables, the Validation Rules, the cell ↔ field bindings and the limit
   values all follow. (Output Schema JSON is re-printed when its structure changes.)
   ============================================================ */

const validName = s => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s);
const joinPath = (parent, name) => (parent ? parent + '.' + name : name);
const wordsOf = name => String(name).replace(/_/g, ' ');

// editJSON can only restore variables that were already in the text; for NEW ones, set a raw marker
const rawTok = tok => '@@RAW@@' + tok + '@@';
function printJSON(obj) {
  return JSON.stringify(obj, null, 2).replace(/"@@RAW@@(⟦[^⟧"]*⟧)@@"/g, '$1');
}
// like editJSON, but the callback may also place rawTok(...) values
function editJSONRaw(raw, fn) {
  const sc = scanJSON(raw);
  if (!sc.ok) throw new Error(tr('JSON 有误：', 'Invalid JSON: ') + sc.err);
  const toks = sc.items.filter(x => x.kind === 'tok').sort((x, y) => x.a - y.a);
  let work = raw;
  for (let i = toks.length - 1; i >= 0; i--) work = work.slice(0, toks[i].a) + '"@@T' + i + '@@"' + work.slice(toks[i].b);
  const obj = JSON.parse(work);
  const result = fn(obj);
  const out = printJSON(obj).replace(/"@@T(\d+)@@"/g, (m, n) => toks[Number(n)].text);
  return { text: out, result };
}

const holderOf = def => (def && def.properties ? def : def && def.items && def.items.properties ? def.items : null);
function holderAt(root, parentPath) {
  let cur = root;
  if (parentPath) for (const seg of parentPath.split('.')) {
    const h = holderOf(cur);
    if (!h || !h.properties[seg]) return null;
    cur = h.properties[seg];
  }
  return holderOf(cur);
}
function renameKeyInPlace(obj, oldK, newK) {
  const entries = Object.entries(obj);
  Object.keys(obj).forEach(k => delete obj[k]);
  entries.forEach(([k, v]) => { obj[k === oldK ? newK : k] = v; });
}

// every ⟦kind:path…⟧ whose path is (or sits under) oldPath gets the new prefix
function rewriteTokenPaths(text, oldPath, newPath, kinds) {
  const re = kinds === 'in' ? /⟦(in):([^⟧\n]+)⟧/g : /⟦(limit|field|fields|enum):([^⟧\n]+)⟧/g;
  return String(text).replace(re, (m, kind, rest) => {
    if (rest === oldPath || rest.startsWith(oldPath + '.')) return '⟦' + kind + ':' + newPath + rest.slice(oldPath.length) + '⟧';
    return m;
  });
}
const underPath = (p, base) => p === base || p.startsWith(base + '.');

// the shared blocks T uses whose text has variables under oldPath: ⟦limit|field|fields|enum⟧ in a block of this stage, ⟦in⟧ in a call-2 block when a call-1 field is renamed
function blocksToRewrite(T, stage, oldPath, newPath) {
  return blocksOf(T).filter(b => {
    if (b.stage === stage) return rewriteTokenPaths(b.text, oldPath, newPath) !== b.text;
    return stage === 'c1' && b.stage === 'c2' && rewriteTokenPaths(b.text, oldPath, newPath, 'in') !== b.text;
  });
}

/* ---------- what a rename touches (for the preview) ---------- */
function findMentions(T, oldName) {
  const out = [];
  const re = new RegExp('(?<![\\w.])' + escRe(oldName) + '(?![\\w])', 'g');
  for (const stage of ['c1', 'c2']) {
    if (stage === 'c2' && T.calls === 1 && !(T.c2.system.length || T.c2.user.length)) continue;
    for (const pos of ['system', 'optim', 'user']) {
      for (const cell of T[stage][pos] || []) {
        const toks = tokensIn(cell.text);
        let m;
        re.lastIndex = 0;
        while ((m = re.exec(cell.text))) {
          if (toks.some(t => m.index >= t.a && m.index < t.b)) continue;
          const ls = cell.text.lastIndexOf('\n', m.index) + 1;
          let le = cell.text.indexOf('\n', m.index); if (le < 0) le = cell.text.length;
          out.push({ id: cell.id + ':' + m.index, stage, pos, cell, a: m.index, b: m.index + oldName.length, snippet: cell.text.slice(ls, le).trim().slice(0, 110) });
        }
      }
    }
  }
  return out;
}

function renamePreview(T, stage, path, newName) {
  const node = nodeAt(T, stage, path);
  if (!node) return null;
  const A = analyzeStage(T, stage);
  const sibling = nodesOf(T, stage).find(n => n.parent === node.parent && n.name === newName && n.path !== path);
  let problem = '';
  if (!newName) problem = tr('请填新名字', 'Enter the new name');
  else if (!validName(newName)) problem = tr('名字只能用字母、数字和下划线，且不能以数字开头', 'A name can only use letters, digits and underscores, and cannot start with a digit');
  else if (sibling) problem = tr('同一层已经有「' + newName + '」了', '"' + newName + '" already exists at this level');
  const L = T.L[stage] || {};
  const texts = stageCellsAll(T, stage).map(c => c.text).concat([schemaRaw(T, stage)], stage === ownerStage(T) ? [T.validation] : []);
  let tokenCount = 0;
  for (const t of texts.concat(blocksOf(T).filter(b => b.stage === stage).map(b => b.text))) for (const tk of tokensIn(t)) { const m = /^(limit|field|fields|enum):(.+)$/.exec(tk.name); if (m && underPath(m[2], path)) tokenCount++; }
  // shared blocks of this prompt whose text holds variables of this field (they read THIS prompt's schema, so the rename must reach into them)
  const blocks = blocksToRewrite(T, stage, path, joinPath(node.parent, newName || '_')).map(b => ({ b, others: usedTemplates(blockUsers(b)).filter(U => U !== T).map(U => U.name) }));
  return {
    node, problem, blocks,
    validation: !node.parent && stage === ownerStage(T) && validationHasKey(T, node.name),
    limitKeys: Object.keys(L).filter(k => k.startsWith(path + '.')),
    tokens: tokenCount,
    bindings: stageCellsAll(T, stage).filter(c => c.field && underPath(c.field, path)).length,
    boundCells: !node.parent ? T[stage].system.filter(c => boundNode(c, A.nodes) === node) : [],
    mentions: findMentions(T, node.name),
    mapping: stage === ownerStage(T) && !node.parent,
  };
}
function validationHasKey(T, key) {
  const sc = scanJSON(String(T.validation || ''));
  return sc.ok && sc.items.some(x => x.kind === 'key' && x.path.length === 1 && x.key === key);
}

/* ---------- rename ---------- */
function renameNode(T, stage, path, newName, mentionIds) {
  const node = nodeAt(T, stage, path);
  if (!node) throw new Error(tr('找不到字段 ', 'Field not found: ') + path);
  const pv = renamePreview(T, stage, path, newName);
  if (pv.problem) throw new Error(pv.problem);
  const oldName = node.name, newPath = joinPath(node.parent, newName);

  // mentions are located by offsets: rewrite those first, while the offsets are valid
  const byCell = new Map();
  for (const m of pv.mentions.filter(x => (mentionIds || []).includes(x.id))) {
    if (!byCell.has(m.cell)) byCell.set(m.cell, []);
    byCell.get(m.cell).push({ a: m.a, b: m.b, text: newName });
  }
  for (const [cell, edits] of byCell) cell.text = replaceSpans(cell.text, edits);

  setSchemaRaw(T, stage, editJSONRaw(schemaRaw(T, stage), root => {
    const h = holderAt(root, node.parent);
    renameKeyInPlace(h.properties, oldName, newName);
    if (Array.isArray(h.required)) h.required = h.required.map(r => (r === oldName ? newName : r));
  }).text);
  if (!node.parent && stage === ownerStage(T) && validationHasKey(T, oldName)) {
    T.validation = editJSONRaw(T.validation, root => renameKeyInPlace(root, oldName, newName)).text;
  }
  const L = T.L[stage];
  for (const k of Object.keys(L)) {
    if (underPath(k, path + '.') || k.startsWith(path + '.')) {
      const nk = newPath + k.slice(path.length);
      L[nk] = L[k]; delete L[k];
    }
  }
  const rw = t => rewriteTokenPaths(t, path, newPath);
  stageCellsAll(T, stage).forEach(c => {
    c.text = rw(c.text);
    if (c.field && underPath(c.field, path)) c.field = newPath + c.field.slice(path.length);
  });
  setSchemaRaw(T, stage, rw(schemaRaw(T, stage)));
  if (stage === ownerStage(T)) T.validation = rw(T.validation);
  if (stage === 'c1') [].concat(T.c2.system, T.c2.user).forEach(c => { c.text = rewriteTokenPaths(c.text, path, newPath, 'in'); });
  // ...and the variables inside the shared blocks it uses (a block's text is not in the cells above)
  for (const b of blocksOf(T)) {
    if (b.stage === stage) b.text = rw(b.text);
    else if (stage === 'c1' && b.stage === 'c2') b.text = rewriteTokenPaths(b.text, path, newPath, 'in');
  }
  return { newPath, mentions: (mentionIds || []).length };
}

/* ---------- add a field (top level or under an object) ---------- */
// spec: { name, kind:'text'|'list'|'object', parent?:path, children?:[names], required, chars:{min,max}|null, items:{min,max}|null, itemChars:{min,max}|null,
//         validation, scaffold:boolean, cellId? }   with cellId the explanation is written into that cell instead of a new one
function addField(T, stage, spec) {
  const name = spec.name;
  const parent = spec.parent || '';
  if (!validName(name)) throw new Error(tr('名字只能用字母、数字和下划线，且不能以数字开头', 'A name can only use letters, digits and underscores, and cannot start with a digit'));
  if (nodesOf(T, stage).some(n => n.parent === parent && n.name === name)) throw new Error(tr('已经有一个叫「' + name + '」的字段', 'There is already a field called "' + name + '"'));
  const path = joinPath(parent, name);
  const kind = spec.kind;
  const L = T.L[stage];
  const lim = (key, o) => { if (o && (o.min != null || o.max != null)) { L[path + '.' + key] = { min: o.min, max: o.max }; return true; } return false; };
  const hasChars = kind === 'text' && lim('chars', spec.chars);
  const hasItems = kind === 'list' && lim('items', spec.items);
  const hasIchars = kind === 'list' && lim('ichars', spec.itemChars);
  const tk = (key, part) => rawTok('⟦limit:' + path + '.' + key + '.' + part + '⟧');
  const kids = kind === 'object' ? (spec.children || []).filter(Boolean) : [];

  // literal lists in the prompt that mirror the parent's children must learn about the new child
  let siblingNames = null;
  if (parent) { const pn = nodeAt(T, stage, parent); siblingNames = pn && childProps(pn) ? Object.keys(childProps(pn)) : null; }

  setSchemaRaw(T, stage, editJSONRaw(schemaRaw(T, stage), root => {
    const h = holderAt(root, parent);
    if (!h) throw new Error(tr('找不到父字段 ', 'Parent field not found: ') + parent);
    if (!h.properties || typeof h.properties !== 'object') h.properties = {};
    let def;
    if (kind === 'object') {
      def = { type: 'object', properties: {}, required: kids.slice(), additionalProperties: false };
      kids.forEach(k => { def.properties[k] = { type: 'string' }; });
    } else if (kind === 'list') {
      def = { type: 'array', items: { type: 'string' } };
      if (hasIchars) { if (spec.itemChars.min != null) def.items.minLength = tk('ichars', 'min'); if (spec.itemChars.max != null) def.items.maxLength = tk('ichars', 'max'); }
      if (hasItems) { if (spec.items.min != null) def.minItems = tk('items', 'min'); if (spec.items.max != null) def.maxItems = tk('items', 'max'); }
    } else {
      def = { type: 'string' };
      if (hasChars) { if (spec.chars.min != null) def.minLength = tk('chars', 'min'); if (spec.chars.max != null) def.maxLength = tk('chars', 'max'); }
    }
    h.properties[name] = def;
    if (spec.required) h.required = (Array.isArray(h.required) ? h.required : []).concat(name);
  }).text);

  let validationAdded = false;
  if (spec.validation && !parent && stage === ownerStage(T) && !validationInfo(T, stage).schemaLike) {
    const rule = {};
    if (hasChars) { if (spec.chars.min != null) rule.min_chars = rawTok('⟦limit:' + name + '.chars.min⟧'); if (spec.chars.max != null) rule.max_chars = rawTok('⟦limit:' + name + '.chars.max⟧'); }
    if (hasItems) rule.exact_items = rawTok('⟦limit:' + name + '.items.val⟧');
    if (Object.keys(rule).length) {
      T.validation = editJSONRaw(String(T.validation || '').trim() ? T.validation : '{}', root => { root[name] = rule; }).text;
      validationAdded = true;
    }
  }

  const lines = [];
  if (kind === 'object') {
    lines.push('Select the ' + wordsOf(name) + ' using these fields:', '', '⟦fields:' + path + '⟧');
  } else if (kind === 'list') {
    lines.push(hasItems ? 'Write exactly ⟦limit:' + path + '.items.val⟧ ' + wordsOf(name) + '.' : 'Write the ' + wordsOf(name) + '.');
    if (hasIchars) {
      lines.push('', 'Each item:');
      if (spec.itemChars.min != null) lines.push('- Minimum: ⟦limit:' + path + '.ichars.min⟧ characters');
      if (spec.itemChars.max != null) lines.push('- Maximum: ⟦limit:' + path + '.ichars.max⟧ characters');
    }
  } else {
    lines.push('Write the ' + wordsOf(name) + '.');
    if (hasChars) {
      lines.push('');
      if (spec.chars.min != null) lines.push('- Minimum: ⟦limit:' + path + '.chars.min⟧ characters');
      if (spec.chars.max != null) lines.push('- Maximum: ⟦limit:' + path + '.chars.max⟧ characters');
    }
  }

  let cell = null, wroteInto = null, listsUpdated = 0;
  if (parent) {
    if (siblingNames) {
      for (const c of [].concat(T[stage].system, T[stage].optim || [])) {
        const blk = listBlocks(c.text).find(x => sameSet(x.items.map(i => i.name), siblingNames));
        if (blk) { c.text = replaceSpans(c.text, [{ a: blk.b, b: blk.b, text: '\n- ' + name }]); listsUpdated++; }
      }
    }
  } else if (spec.cellId) {
    const target = T[stage].system.find(c => c.id === spec.cellId);
    if (target) {
      target.text = (target.text.trim() ? target.text.replace(/\s+$/, '') + '\n\n' : '') + lines.join('\n');
      if (!target.field && !boundNode(target, nodesOf(T, stage))) target.field = name;
      wroteInto = target;
    }
  } else if (spec.scaffold) {
    cell = mkCell({ title: wordsOf(name).toUpperCase(), text: lines.join('\n'), field: name });
    cell.orig = cell.text;
    T[stage].system.push(cell);
  }
  return { cell, wroteInto, validationAdded, path, listsUpdated };
}

// a cell for a field that has none: plain text with its current limits written as numbers
// (so "联动" can pick them up afterwards)
function scaffoldCellFor(T, stage, node) {
  const d = node.def;
  const lines = [];
  const kind = node.kind;
  if (kind === 'list' || kind === 'listobj') {
    const n = fixedCount(d);
    lines.push(n ? 'Write exactly ' + n + ' ' + wordsOf(node.name) + '.' : 'Write the ' + wordsOf(node.name) + '.');
    const it = d.items || {};
    if (it.minLength != null || it.maxLength != null) {
      lines.push('', 'Each item:');
      if (it.minLength != null) lines.push('- Minimum: ' + it.minLength + ' characters');
      if (it.maxLength != null) lines.push('- Maximum: ' + it.maxLength + ' characters');
    }
  } else {
    lines.push('Write the ' + wordsOf(node.name) + '.');
    if (d.minLength != null || d.maxLength != null) {
      lines.push('');
      if (d.minLength != null) lines.push('- Minimum: ' + d.minLength + ' characters');
      if (d.maxLength != null) lines.push('- Maximum: ' + d.maxLength + ' characters');
    }
  }
  const cell = mkCell({ title: wordsOf(node.name).toUpperCase(), text: lines.join('\n'), field: node.path });
  cell.orig = cell.text;
  T[stage].system.push(cell);
  return cell;
}

/* ---------- remove ---------- */
function removeNode(T, stage, path, opts) {
  const node = nodeAt(T, stage, path);
  if (!node) throw new Error(tr('找不到字段 ', 'Field not found: ') + path);
  const A = analyzeStage(T, stage);
  const bound = !node.parent ? T[stage].system.filter(c => boundNode(c, A.nodes) === node) : [];

  // variables that point at the field turn back into plain text first
  const rep = t => String(t).replace(/⟦(limit|field|fields|enum):([^⟧\n]+)⟧/g, (m, kind, rest) => {
    if (!underPath(rest, path)) return m;
    const v = resolveToken(kind + ':' + rest, T, stage);
    return v == null ? m : v;
  });
  stageCellsAll(T, stage).forEach(c => { c.text = rep(c.text); });
  setSchemaRaw(T, stage, rep(schemaRaw(T, stage)));
  if (stage === ownerStage(T)) T.validation = rep(T.validation);
  if (stage === 'c1') {
    [].concat(T.c2.system, T.c2.user).forEach(c => {
      c.text = c.text.replace(/⟦in:([^⟧\n]+)⟧/g, (m, rest) => (underPath(rest, path) ? (resolveToken('in:' + rest, T, 'c2') || m) : m));
    });
  }

  setSchemaRaw(T, stage, editJSONRaw(schemaRaw(T, stage), root => {
    const h = holderAt(root, node.parent);
    delete h.properties[node.name];
    if (Array.isArray(h.required)) h.required = h.required.filter(r => r !== node.name);
  }).text);
  if (!node.parent && stage === ownerStage(T) && validationHasKey(T, node.name)) {
    T.validation = editJSONRaw(T.validation, root => { delete root[node.name]; }).text;
  }
  const L = T.L[stage];
  for (const k of Object.keys(L)) if (k.startsWith(path + '.')) delete L[k];
  stageCellsAll(T, stage).forEach(c => { if (c.field && underPath(c.field, path)) c.field = ''; });
  if (opts && opts.deleteCells) {
    for (const c of bound) { const i = T[stage].system.indexOf(c); if (i >= 0) T[stage].system.splice(i, 1); }
  }
  return { cells: bound.length };
}

function setRequired(T, stage, path, on) {
  const node = nodeAt(T, stage, path);
  if (!node) return;
  setSchemaRaw(T, stage, editJSONRaw(schemaRaw(T, stage), root => {
    const h = holderAt(root, node.parent);
    const req = Array.isArray(h.required) ? h.required.filter(r => r !== node.name) : [];
    if (on) req.push(node.name);
    h.required = req;
  }).text);
}

/* ---------- the values of an enum (a field whose value must be one of a list) ---------- */
function enumRef(root, path) {
  const def = defAt(root, path);
  if (!def) return null;
  return Array.isArray(def.enum) ? def.enum : def.items && Array.isArray(def.items.enum) ? def.items.enum : null;
}
// '' when the value is fine to add (or to rename `except` to)
function enumProblem(node, value, except) {
  const v = String(value).trim();
  if (!v) return tr('值不能为空', 'The value cannot be empty');
  if (/[\n"\\]/.test(v)) return tr('值里不能有换行、引号和反斜杠', 'A value cannot contain a line break, a quote or a backslash');
  if ((node.enum || []).some(x => x === v && x !== except)) return tr('已经有「' + v + '」了', '"' + v + '" is already there');
  return '';
}
function enumEdit(T, stage, path, fn) {
  setSchemaRaw(T, stage, editJSONRaw(schemaRaw(T, stage), root => {
    const arr = enumRef(root, path);
    if (!arr) throw new Error(tr('找不到这个字段的可选值', 'This field has no list of allowed values'));
    fn(arr);
  }).text);
}
function enumAdd(T, stage, path, value) {
  const v = String(value).trim();
  enumEdit(T, stage, path, arr => { arr.push(v); });
}
function enumRemove(T, stage, path, value) {
  enumEdit(T, stage, path, arr => {
    if (arr.length <= 1) throw new Error(tr('至少要留一个可选值', 'At least one allowed value must stay'));
    const i = arr.indexOf(value);
    if (i < 0) throw new Error(tr('没有这个值：', 'No such value: ') + value);
    arr.splice(i, 1);
  });
}
// rename a value in place; mentionIds = the places in the prompt's text (plain words, not variables) to change too
function enumRename(T, stage, path, oldV, newV, mentionIds) {
  const picked = findMentions(T, oldV).filter(x => (mentionIds || []).includes(x.id));
  enumEdit(T, stage, path, arr => {
    const i = arr.indexOf(oldV);
    if (i < 0) throw new Error(tr('没有这个值：', 'No such value: ') + oldV);
    arr[i] = newV;
  });
  const byCell = new Map();
  for (const m of picked) { if (!byCell.has(m.cell)) byCell.set(m.cell, []); byCell.get(m.cell).push({ a: m.a, b: m.b, text: newV }); }
  for (const [cell, edits] of byCell) cell.text = replaceSpans(cell.text, edits);
  return { mentions: picked.length };
}
