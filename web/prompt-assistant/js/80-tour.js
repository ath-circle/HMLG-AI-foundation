/* ============================================================
   Guided tour: the shared tour engine (/export-template/tour.js, also used by the other tool pages) pointed at
   this page. boot.js sets APP.onReady = setupTour, so the engine is only loaded once there is a prompt on screen
   to point at; it offers the tour on a first visit and the topbar's Tour button replays it. If the engine cannot
   load, nothing else changes.

   A step is { target, section, title, body, enter }:
     target   a selector; a step whose target is not on screen is skipped
              (a 1-call prompt has no Call 2, a production prompt has no 合回生产 button...)
     enter    puts the page in the state the step needs (opens a section, switches a tab) before it is located
   The page is put back the way it was when the tour ends.
   ============================================================ */

const TOUR_SEC = {
  see: { zh: '认识页面', en: 'The page' },
  edit: { zh: '编辑', en: 'Editing' },
  link: { zh: '联动', en: 'Linking' },
  look: { zh: '预览、检查、对比', en: 'Preview & checks' },
  ship: { zh: '保存与推送', en: 'Save & push' },
};

// Put the page in a state: stage ('c1' | 'c2'), open (section keys), cell ('c1.system': open that part's first
// cell), side ('preview' | 'checks' | 'diff'), rail (the template list is a drawer on narrow screens).
// Only redraws what actually changed, so it is cheap to run again (the engine runs it on every render).
function tourView(v) {
  const T = cur();
  if (!T) return;
  let main = false, side = false, chrome = false;
  if (v.stage && T.calls === 2 && S.stage !== v.stage) { S.stage = v.stage; S.pvStage = null; main = side = true; }
  for (const k of v.open || []) if (S.closed.has(k)) { S.closed.delete(k); main = true; }
  if (v.cell) {
    const [st, pos] = v.cell.split('.');
    const c = (T[st] && T[st][pos] || [])[0];
    if (c && !S.open.has(c.id)) { S.open.add(c.id); main = true; }
  }
  if (v.side && S.side !== v.side) { S.side = v.side; side = true; }
  if (v.rail !== undefined && window.innerWidth <= 1280 && S.railOpen !== v.rail) { S.railOpen = v.rail; chrome = true; }
  if (main) renderMain();
  if (main || side) renderSide();
  if (chrome) syncChrome();
}

const TOUR_STEPS = [
  /* ---------- the page ---------- */
  {
    section: TOUR_SEC.see, target: '#rail .rail-list', enter: () => tourView({ rail: true }),
    title: { zh: '左边：Airtable 里的每一行 prompt', en: 'Left: every row of the Prompt Manager' },
    body: {
      zh: '<p>这里是 Prompt Manager 里的每一行，按 Marketplace 分组；测试模板缩进排在它派生自的生产模板下面。</p><ul><li>点一项就打开它</li><li>每项有 Prompt Code、生产/测试、几次调用、Scope</li><li>圆点是状态：已同步 / 有未推送的改动 / Airtable 里被别人改过 / 还没推送过</li></ul>',
      en: '<p>Every row of the Prompt Manager, grouped by marketplace; a test copy sits indented under the production prompt it came from.</p><ul><li>Click one to open it</li><li>Each shows its Prompt Code, production/test, number of calls and Scope</li><li>The dot is its state: in sync / unpushed changes / changed in Airtable by someone else / never pushed</li></ul>',
    },
  },
  {
    section: TOUR_SEC.see, target: '#rail .rail-top', enter: () => tourView({ rail: true }),
    title: { zh: '搜索、筛选、新建', en: 'Search, filter, new' },
    body: {
      zh: '<p>按名字、Marketplace、Prompt Code 搜索；按 Marketplace、生产/测试、几次调用筛选。</p><p><b>新建</b>可以从空白开始，也可以从任何一个现有模板复制出来再改。左下角的「刷新 Airtable」会重新读一遍 Airtable。</p>',
      en: '<p>Search by name, marketplace or Prompt Code; filter by marketplace, production/test, number of calls.</p><p><b>New</b> starts blank or from a copy of any existing prompt. “Refresh Airtable” at the bottom re-reads Airtable.</p>',
    },
  },
  {
    section: TOUR_SEC.see, target: '.mhead', enter: () => tourView({ rail: false }),
    title: { zh: '这一个 prompt 的信息', en: 'This prompt' },
    body: {
      zh: '<p>名字可以直接改。下面是它的分类：<b>Marketplace</b>、生产/测试、<b>Scope</b>（适用于哪些类目）、1 call 还是 2 calls。</p><p>右上角的几个按钮后面会一个个讲。</p>',
      en: '<p>Click the name to rename it. Below it are its classifications: <b>Marketplace</b>, production/test, <b>Scope</b> (which categories it applies to), 1 call or 2 calls.</p><p>The buttons at the top right come up later.</p>',
    },
  },
  {
    section: TOUR_SEC.see, target: '.tabs', enter: () => tourView({ rail: false }),
    title: { zh: 'Call 1 / Call 2', en: 'Call 1 / Call 2' },
    body: {
      zh: '<p>两段式的 prompt 分两页：<b>Call 1</b> 规划内容（SELECT），<b>Call 2</b> 写文案（WRITE）。一段式只有一页。</p><p>Call 1 的输出交给 Call 2，所以两页的字段是连着的，后面「联动」会讲。</p>',
      en: '<p>A two-call prompt has two pages: <b>Call 1</b> plans the content (SELECT), <b>Call 2</b> writes the copy (WRITE). A one-call prompt has just one.</p><p>Call 1\'s output is Call 2\'s input, so their fields are linked (see Linking).</p>',
    },
  },

  /* ---------- editing ---------- */
  {
    section: TOUR_SEC.edit, target: '[data-sec="c1.system"] .cell-h', enter: () => tourView({ rail: false, stage: 'c1', open: ['c1.system'], cell: 'c1.system' }),
    title: { zh: '一格 = 字段里的一段', en: 'A cell is one part of a field' },
    body: {
      zh: '<p>Airtable 里一个很长的字段（比如 Call 1 System Prompt）按「# 标题」切成一格一格。每格单独改；推送时按顺序拼回去，没改过的格子一字不差。</p><ul><li>开关：先停用不想要的格子，它就不进推送内容</li><li>↑ ↓ 或拖动调顺序；也可以复制、删除（删除要点两次）</li><li>每个位置底部有「添加一格」和「从其它模板复制一格…」</li></ul>',
      en: '<p>A long Airtable field (say Call 1 System Prompt) is cut into cells at its “# heading” lines. Edit each cell on its own; a push joins them back in order, and cells you did not touch come out byte for byte.</p><ul><li>The switch turns a cell off so it is left out of the push</li><li>↑ ↓ or drag to reorder; copy; delete (click twice)</li><li>Each part has “Add a cell” and “Copy a cell from another prompt…” at the bottom</li></ul>',
    },
  },
  {
    section: TOUR_SEC.edit, target: '[data-sec="c1.system"] .ed-f', enter: () => tourView({ rail: false, stage: 'c1', open: ['c1.system'], cell: 'c1.system' }),
    title: { zh: '格子底部的工具', en: 'Tools under a cell' },
    body: {
      zh: '<ul><li><b>插入变量…</b>：把数字、字段清单换成变量 <code>⟦…⟧</code>，和 Schema、校验共用同一个值</li><li><b>新字段…</b>：在这一格里新增一个输出字段，Output Schema、校验、Call 2 一起跟上</li><li><b>设为共享块…</b>：存进共享库，很多 prompt 共用一份</li><li><b>从其它模板替换…</b>：用另一个 prompt 里的同名格子替换这一格</li></ul><p><code>⟦ ⟧</code> 是这个工具自己的变量，不要和 User Template 里的 <code>{slot}</code>、没人填的 <code>{{ }}</code> 混了。</p>',
      en: '<ul><li><b>Insert variable…</b> turns numbers and field lists into variables <code>⟦…⟧</code> shared with the Schema and Validation</li><li><b>New field…</b> adds an output field from this cell; the Output Schema, Validation and Call 2 follow</li><li><b>Make a shared block…</b> puts it in the shared library, one text for many prompts</li><li><b>Replace from another prompt…</b> replaces this cell with the same cell from another prompt</li></ul><p><code>⟦ ⟧</code> are this tool\'s own variables; do not mix them up with the <code>{slot}</code> of a User Template or a <code>{{ }}</code> that nobody fills.</p>',
    },
  },

  /* ---------- linking ---------- */
  {
    section: TOUR_SEC.link, target: '[data-sec="c1.contract"] .ct-intro', enter: () => tourView({ rail: false, stage: 'c1', open: ['c1.contract'] }),
    title: { zh: '字段和长度：三处连成一处', en: 'Fields and lengths: three places, one value' },
    body: {
      zh: '<p>一个字段的要求会同时写在三个地方：<b>System Prompt 的文字</b>、<b>Output Schema</b>、<b>Validation Rules</b>。这一节把三处连起来：改一处，另外两处跟着变。</p>',
      en: '<p>What a field must look like is written in three places at once: the <b>System Prompt text</b>, the <b>Output Schema</b> and the <b>Validation Rules</b>. This section ties them together: change one and the other two follow.</p>',
    },
  },
  {
    section: TOUR_SEC.link, target: '[data-sec="c1.contract"] .ftable', enter: () => tourView({ rail: false, stage: 'c1', open: ['c1.contract'] }),
    title: { zh: '字段 ↔ 讲它的格子 ↔ 校验', en: 'Field ↔ its cell ↔ its validation' },
    body: {
      zh: '<p>每个 Output Schema 字段对应 System Prompt 里讲它的那一格（没有会提示，可以一键新建），以及 Validation Rules 里有没有它。</p><p>在 System Prompt 的字段清单里<b>新写一个名字</b>，离开这一格时会自动补进 Output Schema（可以撤销）。改名、删除时，Schema、校验、文字里的变量一起改。</p>',
      en: '<p>Each Output Schema field is matched with the System Prompt cell that talks about it (a missing one is flagged, with a button to create it) and with its Validation Rules key.</p><p>Write a <b>new name</b> in a System Prompt field list and it is added to the Output Schema when you leave the cell (undoable). Renaming or deleting changes the Schema, the Validation and the variables in the text together.</p>',
    },
  },
  {
    section: TOUR_SEC.link, target: '[data-sec="c1.contract"] .lim-sum', enter: () => tourView({ rail: false, stage: 'c1', open: ['c1.contract'] }),
    title: { zh: '长度 / 条数：同一个值，三处共用', en: 'Lengths and counts: one value' },
    body: {
      zh: '<p>比如「830–1300 字符」同时写在文字、Schema、校验里。点<b>联动</b>，写死的数字就换成变量 <code>⟦limit:…⟧</code>：改一个数字，三处一起变；三处写得不一致会标「对不上」。</p><p>推送到 Airtable 的永远是展开后的普通文字，看不到 <code>⟦ ⟧</code>。</p>',
      en: '<p>A range like “830–1300 characters” appears in the text, the Schema and the Validation. <b>Link</b> swaps the hard-coded numbers for a variable <code>⟦limit:…⟧</code>: change one number and all three follow; places that disagree are flagged “Mismatch”.</p><p>What is pushed to Airtable is always the expanded plain text, never a <code>⟦ ⟧</code>.</p>',
    },
  },
  {
    section: TOUR_SEC.link, target: '[data-sec="c2.contract"] .xtable', enter: () => tourView({ rail: false, stage: 'c2', open: ['c2.contract'] }),
    title: { zh: 'Call 1 的输出 → Call 2', en: 'Call 1 output → Call 2' },
    body: {
      zh: '<p>Call 2 只靠 Call 1 的输出拿内容。这张表列出 Call 1 的每个字段，Call 2 的 System Prompt 有没有用到。</p><p>「让 Call 2 引用…」会加一句 <code>Use the approved ⟦in:字段⟧ from the content plan.</code>：是<b>引用</b>，Call 1 里改名或删除，Call 2 跟着变，不会悬空。</p>',
      en: '<p>Call 2 only gets its content from Call 1\'s output. This table lists each Call 1 field and whether Call 2\'s System Prompt uses it.</p><p>“Make Call 2 use them…” adds <code>Use the approved ⟦in:field⟧ from the content plan.</code> It is a <b>reference</b>: rename or delete the field in Call 1 and Call 2 follows, nothing dangles.</p>',
    },
  },
  {
    section: TOUR_SEC.link, target: '#rail [data-act="lib-open"]', enter: () => tourView({ rail: true }),
    title: { zh: '共享库：一处改，处处变', en: 'Shared library: edit once, change everywhere' },
    body: {
      zh: '<p>把一格文字存成<b>共享块</b>，很多 prompt 引用同一份：在哪里改一次，用到它的 prompt 一起变。范围是整个 Marketplace，或你自己挑的一个分组（可以跨 Marketplace）。</p><p>Airtable 里存的仍是展开后的普通文字；受影响的 prompt 会变成「有未推送的改动」，可以批量推送。</p>',
      en: '<p>Save a cell as a <b>shared block</b> and many prompts reference one text: edit it anywhere and every prompt that uses it changes. The scope is a whole marketplace, or a group you pick (it may span marketplaces).</p><p>Airtable still holds the expanded plain text; affected prompts show “Unpushed changes” and can be pushed in one go.</p>',
    },
  },

  /* ---------- look ---------- */
  {
    section: TOUR_SEC.look, target: '#side', enter: () => tourView({ rail: false, side: 'preview' }),
    title: { zh: '预览：模型实际收到什么', en: 'Preview: what the model receives' },
    body: {
      zh: '<p>右边的<b>预览</b>是模型真正收到的内容：System、User 和 Response format。变量已经换成它现在的值；点任意一段，跳到对应的格子。</p>',
      en: '<p>The <b>preview</b> is what the model really gets: System, User and Response format. Variables show their current values; click any part to jump to its cell.</p>',
    },
  },
  {
    section: TOUR_SEC.look, target: '#side', enter: () => tourView({ rail: false, side: 'checks' }),
    title: { zh: '检查：哪里可能出错', en: 'Checks: what could be wrong' },
    body: {
      zh: '<p>字段对不上、长度三处不一致、变量没定义、<code>{{ }}</code> 没人填、白名单和 User Template 对不上……都在这里列出来，能一键修的带按钮。</p><p><b>有错误时推送会被拦住</b>，警告不拦。</p>',
      en: '<p>Fields that do not match, lengths that disagree, undefined variables, a <code>{{ }}</code> nobody fills, a whitelist that does not match the User Template... all listed here, with a fix button where one is possible.</p><p><b>Errors block a push</b>; warnings do not.</p>',
    },
  },
  {
    section: TOUR_SEC.look, target: '#side', enter: () => tourView({ rail: false, side: 'diff' }),
    title: { zh: '对比：我改了什么', en: 'Diff: what I changed' },
    body: {
      zh: '<p>我的版本和 Airtable 现状逐行对比；测试模板还能和它派生自的生产模板对比。别人直接在 Airtable 里改过的内容也会在这里提醒你，可以先拉回来。</p>',
      en: '<p>My version against what Airtable holds now, line by line; a test prompt can also be compared with the production prompt it came from. Edits someone made straight in Airtable show up here too, and you can pull them in first.</p>',
    },
  },

  /* ---------- save and push ---------- */
  {
    section: TOUR_SEC.ship, target: '.sbchip', enter: () => tourView({ rail: false }),
    title: { zh: '草稿自动存到 Supabase', en: 'Drafts save to Supabase by themselves' },
    body: {
      zh: '<p>带变量的「源」改完约 1 秒自动保存到 Supabase，换电脑、别的 admin 也能接着改。两个人改了同一份会标<b>冲突</b>，不会悄悄覆盖，由你选保留哪边。点这里看详情。</p>',
      en: '<p>The source, with its variables, is saved to Supabase about a second after you stop typing, so you can carry on from another computer or another admin can. If two people changed the same one it is flagged a <b>conflict</b> and never overwritten silently; you choose. Click for details.</p>',
    },
  },
  {
    section: TOUR_SEC.ship, target: '[data-act="push-open"]', enter: () => tourView({ rail: false }),
    title: { zh: '推到 Airtable', en: 'Push to Airtable' },
    body: {
      zh: '<p>先让你看清楚：哪些字段有改动、检查有没有错误、Airtable 上这一行有没有被别人改过。只写 Prompt Manager 里的输入字段。</p><p><b>Publish 是另一件事</b>：生产 marketplace 默认只写 Airtable；勾了 Publish 还要输入 marketplace 名字再确认一次。</p>',
      en: '<p>First it shows what will happen: which fields changed, whether the checks pass, and whether someone edited the row in Airtable meanwhile. It only writes the input fields of the Prompt Manager.</p><p><b>Publish is a separate thing</b>: for a production marketplace a push only writes Airtable; ticking Publish also asks you to type the marketplace name.</p>',
    },
  },
  {
    section: TOUR_SEC.ship, target: '[data-act="fork-open"], [data-act="promote-open"]', enter: () => tourView({ rail: false }),
    title: { zh: '测试：Fork 与合回生产', en: 'Testing: fork and promote' },
    body: {
      zh: '<p>生产 prompt 上有 <b>Fork 成测试</b>：复制一份测试（Marketplace 变成「原名-后缀」），生产那一行完全不动。测试做好后，在测试 prompt 上点<b>合回生产</b>，把有用的改动勾选搬回去。</p>',
      en: '<p>A production prompt has <b>Fork as test</b>: it makes a test copy (marketplace becomes “name-suffix”) and leaves the production row alone. When the test is good, “Merge back to production” on the test prompt moves the changes you tick back.</p>',
    },
  },
  {
    section: TOUR_SEC.ship, target: '[data-act="del-open"]', enter: () => tourView({ rail: false }),
    title: { zh: '删除：先停用，再确认两次', en: 'Delete: retire first, confirm twice' },
    body: {
      zh: '<p>已经上线的 prompt 不能直接删：要先<b>停用（retire）</b>，再勾选清单、输入名字确认两次，才会删掉 Airtable 的那一行和 Supabase 里的源。已发布过的历史版本会留着。</p>',
      en: '<p>A prompt that is live cannot just be deleted: <b>retire</b> it first, then tick the checklist and type its name, twice, before the Airtable row and the Supabase source are removed. Versions that were published stay as history.</p>',
    },
  },
  {
    section: TOUR_SEC.ship, target: '#guidelink', enter: () => tourView({ rail: false }),
    title: { zh: '还有完整的使用说明', en: 'And a full guide' },
    body: {
      zh: '<p>每个功能的细节和常见问题（字段被锁、选项缺失、别人改过……）都在这份说明里。这个导览随时可以点旁边的「导览」重看。</p><p>这个工具只有 admin 看得到、用得了。</p>',
      en: '<p>The guide has the details of every feature and the usual problems (locked fields, missing options, someone else\'s edits...). The Tour button next to it replays this tour.</p><p>This tool is only visible to, and usable by, admins.</p>',
    },
  },
];

/* ---------- running it ---------- */
let _tour = null, _tourLoading = false, _tourSnap = null;

// remember how the page looked, so the tour can leave it that way
function tourBegin() {
  document.body.classList.add('touring');
  if (S.modal && !S.modal.locked) closeModal();
  const main = $('#main');
  _tourSnap = {
    sel: S.sel, stage: S.stage, side: S.side, pvStage: S.pvStage, railOpen: S.railOpen,
    open: new Set(S.open), closed: new Set(S.closed), top: main ? main.scrollTop : 0,
  };
}
function tourEnd() {
  document.body.classList.remove('touring');
  const s = _tourSnap;
  _tourSnap = null;
  if (!s || S.status !== 'ready') return;
  S.open = s.open; S.closed = s.closed;
  S.side = s.side; S.pvStage = s.pvStage; S.railOpen = s.railOpen;
  if (byId(s.sel)) { S.sel = s.sel; S.stage = s.stage; }
  renderAll();
  const main = $('#main');
  if (main) main.scrollTop = s.top;
}

async function setupTour() {
  if (_tour || _tourLoading) return;
  _tourLoading = true;
  try {
    const { initTour } = await import('/export-template/tour.js');
    // the steps were written for Airtable: with the rows in Supabase they say Supabase (srcText, 01-i18n.js)
    const swap = t => (t && typeof t === 'object' ? { ...t, zh: srcText(t.zh), en: srcText(t.en) } : srcText(t));
    const steps = TOUR_STEPS.map(st => ({ ...st, title: swap(st.title), body: swap(st.body) }));
    _tour = initTour({ id: 'prompt-assistant', steps, onStart: tourBegin, onEnd: tourEnd });
    const btn = $('#tourbtn');
    if (btn) btn.hidden = false;
  } catch (e) {
    console.warn('导览没能加载（页面照常能用）：', e);
  } finally {
    _tourLoading = false;
  }
}
ACT['tour'] = () => { if (_tour) _tour.start(); };

// the tour engine keeps its own copy of the language (in /export-template/shared.js): hand it the new one
function tourSyncLang() {
  try {
    import('/export-template/shared.js').then(m => { if (m.setLang) m.setLang(LANG); if (_tour) _tour.refresh(); }).catch(() => { /* the engine is not there: nothing to keep in step */ });
  } catch { /* no dynamic import here */ }
}
