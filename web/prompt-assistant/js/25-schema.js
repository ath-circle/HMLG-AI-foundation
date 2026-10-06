/* ============================================================
   Schema helpers.
   - scanJSON: a tolerant JSON scanner that understands ⟦variables⟧ as values,
     so numbers can be swapped for variables without reformatting the text.
   - the field tree of an Output Schema (nodes), and how variables resolve.
   - list blocks in prose ("- a\n- b") and structural edits that keep variables.
   ============================================================ */

function tryJSON(t) {
  try { return { ok: true, v: JSON.parse(t) }; } catch (e) { return { ok: false, err: String((e && e.message) || e) }; }
}

function tokensIn(text) {
  const out = [];
  const re = /⟦([^⟧\n]+)⟧/g;
  let m;
  while ((m = re.exec(text))) out.push({ a: m.index, b: m.index + m[0].length, name: m[1] });
  return out;
}

/* ---------- JSON scanner ---------- */
function scanJSON(text) {
  let i = 0;
  const items = [];
  const fail = msg => { const e = new Error(msg + tr('（第 ', ' (line ') + (text.slice(0, i).split('\n').length) + tr(' 行）', ')')); throw e; };
  const ws = () => { while (i < text.length && /\s/.test(text[i])) i++; };
  const str = () => {
    const a = i;
    i++;
    while (i < text.length) {
      const c = text[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '"') { i++; return JSON.parse(text.slice(a, i)); }
      i++;
    }
    fail(tr('字符串没有结束', 'the string never ends'));
    return '';
  };
  const val = path => {
    ws();
    const c = text[i], a = i;
    if (c === '{') return obj(path);
    if (c === '[') return arr(path);
    if (c === '"') { const v = str(); items.push({ kind: 'str', a, b: i, path, value: v }); return; }
    if (c === '⟦') {
      const e = text.indexOf('⟧', i);
      if (e < 0) fail(tr('变量没有结束', 'the variable is never closed'));
      i = e + 1;
      items.push({ kind: 'tok', a, b: i, path, text: text.slice(a, i) });
      return;
    }
    const m = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i, i + 40));
    if (!m) fail(tr('这里应该是一个值', 'a value is expected here'));
    i += m[0].length;
    const num = /^[-\d]/.test(m[0]);
    items.push({ kind: num ? 'num' : 'lit', a, b: i, path, value: num ? Number(m[0]) : m[0] });
  };
  const obj = path => {
    i++; ws();
    if (text[i] === '}') { i++; return; }
    for (;;) {
      ws();
      if (text[i] !== '"') fail(tr('这里应该是字段名', 'a field name is expected here'));
      const a = i, k = str();
      items.push({ kind: 'key', a, b: i, path: path.concat(k), key: k, parent: path });
      ws();
      if (text[i] !== ':') fail(tr('字段名后面应该是冒号', 'a colon is expected after the field name'));
      i++;
      val(path.concat(k));
      ws();
      if (text[i] === ',') { i++; continue; }
      if (text[i] === '}') { i++; return; }
      fail(tr('这里应该是逗号或 }', 'a comma or } is expected here'));
    }
  };
  const arr = path => {
    i++; ws();
    if (text[i] === ']') { i++; return; }
    for (let n = 0; ; n++) {
      val(path.concat(n));
      ws();
      if (text[i] === ',') { i++; continue; }
      if (text[i] === ']') { i++; return; }
      fail(tr('这里应该是逗号或 ]', 'a comma or ] is expected here'));
    }
  };
  try {
    val([]); ws();
    if (i < text.length) fail(tr('后面还有多余的内容', 'there is extra content at the end'));
    return { ok: true, items };
  } catch (e) {
    return { ok: false, err: e.message, items };
  }
}

// where does a schema item live? properties.a.properties.b.items.maxLength -> fields [a,b], inItems, key
function schemaLoc(path) {
  const fields = [];
  let i = 0, inItems = false;
  while (i < path.length) {
    const s = path[i];
    if (s === 'properties' && typeof path[i + 1] === 'string') { fields.push(path[i + 1]); i += 2; inItems = false; continue; }
    if (s === 'items') { inItems = true; i++; continue; }
    break;
  }
  return { fields, inItems, key: path[i], rest: path.length - i };
}

function replaceSpans(text, edits) {
  const list = edits.slice().sort((x, y) => y.a - x.a);
  let out = text;
  for (const e of list) out = out.slice(0, e.a) + e.text + out.slice(e.b);
  return out;
}

// change a JSON text through an object, keeping ⟦variables⟧ (they sit in value positions) intact.
// Re-prints the whole JSON, so use it for structural edits only.
function editJSON(raw, fn) {
  const sc = scanJSON(raw);
  if (!sc.ok) throw new Error(tr('JSON 有误：', 'Invalid JSON: ') + sc.err);
  const toks = sc.items.filter(x => x.kind === 'tok').sort((x, y) => x.a - y.a);
  let work = raw;
  for (let i = toks.length - 1; i >= 0; i--) work = work.slice(0, toks[i].a) + '"@@T' + i + '@@"' + work.slice(toks[i].b);
  const obj = JSON.parse(work);
  const result = fn(obj);
  const out = JSON.stringify(obj, null, 2).replace(/"@@T(\d+)@@"/g, (m, n) => toks[Number(n)].text);
  return { text: out, result };
}

/* ---------- the field tree ---------- */
const _sc = new Map();
const _nc = new WeakMap();

// parsed Output Schema with number variables resolved (null when it is not valid JSON)
function schemaObj(T, stage) {
  const raw = schemaRaw(T, stage);
  const key = T.id + '|' + stage + '|' + raw + '|' + JSON.stringify((T.L && T.L[stage]) || {});
  if (_sc.has(key)) return _sc.get(key);
  const r = tryJSON(resolveLimitTokens(raw, T, stage));
  const out = r.ok && r.v && typeof r.v === 'object' && !Array.isArray(r.v) ? r.v : null;
  if (_sc.size > 400) _sc.clear();
  _sc.set(key, out);
  return out;
}

function buildNodes(obj) {
  const out = [];
  const walk = (holder, parentPath, depth) => {
    const props = holder && holder.properties;
    if (!props) return;
    const req = Array.isArray(holder.required) ? holder.required : [];
    for (const [k, d] of Object.entries(props)) {
      const def = d && typeof d === 'object' ? d : {};
      const path = parentPath ? parentPath + '.' + k : k;
      const type = def.type;
      let kind = 'other';
      if (def.properties) kind = 'object';
      else if (type === 'array') kind = def.items && def.items.properties ? 'listobj' : 'list';
      else if (type === 'string' || (Array.isArray(type) && type.includes('string'))) kind = 'text';
      const en = Array.isArray(def.enum) ? def.enum : (kind === 'list' && def.items && Array.isArray(def.items.enum) ? def.items.enum : null);
      out.push({ path, name: k, parent: parentPath || '', depth, kind, def, required: req.includes(k), enum: en });
      if (kind === 'object') walk(def, path, depth + 1);
      else if (kind === 'listobj') walk(def.items, path, depth + 1);
    }
  };
  walk(obj, '', 0);
  return out;
}
function nodesOf(T, stage) {
  const obj = schemaObj(T, stage);
  if (!obj) return [];
  let n = _nc.get(obj);
  if (!n) { n = buildNodes(obj); _nc.set(obj, n); }
  return n;
}
const nodeAt = (T, stage, path) => nodesOf(T, stage).find(n => n.path === path) || null;

function fixedCount(d) { return d && d.type === 'array' && d.minItems != null && d.minItems === d.maxItems ? d.minItems : null; }
function childProps(node) {
  if (node.kind === 'object') return node.def.properties;
  if (node.kind === 'listobj') return node.def.items.properties;
  return null;
}
function childLines(node) {
  const props = childProps(node);
  if (!props) return null;
  return Object.entries(props).map(([k, d]) => { const n = fixedCount(d); return n && n > 1 ? '- ' + n + ' ' + k : '- ' + k; }).join('\n');
}
const enumLines = node => (node.enum ? node.enum.map(v => '- ' + v).join('\n') : null);
const nodeTypeLabel = n => ({ object: tr('对象', 'object'), listobj: tr('列表（对象）', 'list of objects'), list: tr('列表', 'list'), text: n.enum ? tr('枚举', 'enum') : tr('文本', 'text'), other: n.def.type || '—' }[n.kind]);

/* ---------- variables ---------- */
function resolveLimitTokens(text, T, stage) {
  return String(text).replace(/⟦limit:([^⟧\n]+)⟧/g, (m, p) => {
    const v = limitText(T, stage, p);
    return v == null ? m : v;
  });
}
// ⟦@name⟧ is a shared block (27-blocks.js); ⟦in:path⟧ is a field of Call 1's output named from Call 2 (28-fields.js)
function resolveToken(name, T, stage) {
  if (name.charAt(0) === '@') return resolveBlock(name, T, stage);
  const m = /^(limit|field|fields|enum|in):(.+)$/.exec(name);
  if (!m) return null;
  if (m[1] === 'limit') return limitText(T, stage, m[2]);
  if (m[1] === 'in') { const n1 = nodeAt(T, 'c1', m[2]); return n1 ? n1.name : null; }
  const n = nodeAt(T, stage, m[2]);
  if (!n) return null;
  if (m[1] === 'field') return n.name;
  return m[1] === 'fields' ? childLines(n) : enumLines(n);
}

/* ---------- bullet lists written in prose ---------- */
const LIST_LINE = /^-[ \t]+(?:(\d+)[ \t]+)?([A-Za-z][A-Za-z0-9_]*)[ \t]*$/;
function listBlocks(text) {
  const out = [];
  const lines = String(text).split('\n');
  let off = 0, cur = null;
  for (let i = 0; i <= lines.length; i++) {
    const line = i < lines.length ? lines[i] : null;
    const m = line == null ? null : LIST_LINE.exec(line);
    if (m) {
      if (!cur) cur = { a: off, items: [], lines: [] };
      cur.items.push({ count: m[1] ? Number(m[1]) : null, name: m[2] });
      cur.lines.push(line);
      cur.b = off + line.length;
    } else {
      if (cur && cur.items.length >= 2) { cur.text = cur.lines.join('\n'); out.push(cur); }
      cur = null;
    }
    if (line != null) off += line.length + 1;
  }
  return out;
}
