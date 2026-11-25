// Guided tour of the Field Prompt Manager (engine: /export-template/tour.js).
// A step whose target is not on screen is skipped (e.g. Save for an editor, who only reads).
// enter() puts the page in the state the step needs; the page restores the view when the tour ends.
const SEC = {
  nav: { zh: '页面结构', en: 'Layout' },
  scope: { zh: '选范围', en: 'Pick a scope' },
  field: { zh: '字段设置', en: 'Field settings' },
  mods: { zh: '共用模块', en: 'Shared modules' },
  end: { zh: '保存', en: 'Save' },
}

export function makeSteps({ show }) {
  return [
    {
      section: SEC.nav, target: '#tabs .main', enter: () => show('fields'),
      title: { zh: '字段 Prompt 是主页面', en: 'Field Prompts is the main page' },
      body: {
        zh: '<p>每个平台、每个类目、每个字段的 prompt 都在这里管。字段可以单独选「1 次调用」或「2 次调用（先规划再写）」。</p>',
        en: '<p>The prompt of every field, per marketplace and category, is managed here. Each field picks 1 call or 2 calls (plan, then write).</p>',
      },
    },
    {
      section: SEC.nav, target: '#tabs .mods',
      title: { zh: '三个共用模块', en: 'Three shared modules' },
      body: {
        zh: '<p><b>选择规则</b>放在每个 Call 1（规划）最前面，<b>品牌语气</b>放在每个 Call 2（写作）最前面，按平台写。<b>类目偏好</b>按类目写，附在调用的输入里。</p><p>这三样改一次，所有字段都用上。</p>',
        en: '<p><b>Selection rules</b> lead every Call 1 (planning) and <b>brand voice</b> every Call 2 (writing), per marketplace. <b>Category preferences</b> are per category and attached to the input.</p><p>Change them once and every field uses them.</p>',
      },
    },
    {
      section: SEC.scope, target: '#mkList', enter: () => show('fields'),
      title: { zh: '先选平台', en: 'Pick a marketplace' },
      body: {
        zh: '<p>右边的小标签是这个平台的状态：「旧流程」= 还在用一次生成整套；「已启用」= 已改用字段 Prompt。</p><p>Global 是所有平台的底稿。</p>',
        en: '<p>The tag shows the marketplace’s state: “old flow” still uses the one-call prompt, “on” uses field prompts.</p><p>Global is the base for every marketplace.</p>',
      },
    },
    {
      section: SEC.scope, target: '#tree',
      title: { zh: '再选类目和品类', en: 'Then a category and item type' },
      body: {
        zh: '<p>越具体越优先：品类 > 类目 > Default。没在这一层改的项，自动用上一层的。数字是这一层改了几项。</p>',
        en: '<p>The more specific wins: item type > category > Default. Anything not changed at a level is inherited. The number is how many settings that level changes.</p>',
      },
    },
    {
      section: SEC.field, target: '#fpick',
      title: { zh: '选字段', en: 'Pick a field' },
      body: {
        zh: '<p>一次看一个字段。绿点 = 这个范围会生成它。不生成的字段收在「未使用 +N」里。「这一格共用」放这一格所有字段都要的东西，比如「当产品是套装时」的写法和总开关。</p><p>最右边的「总览」按类目 × 字段列出这个平台在哪些格子改过东西，点格子直接去编辑。</p>',
        en: '<p>One field at a time. A green dot means it is written in this scope; fields that are not written are folded behind “Unused +N”. “Shared in this cell” holds what every field of the cell needs, such as the “when the product is a set” rules and the switch.</p><p>“Overview” at the far right lists, by category × field, where this marketplace changes something; click a cell to edit it.</p>',
      },
    },
    {
      section: SEC.field, target: '#banner',
      title: { zh: '这个范围有没有切换', en: 'Is this scope switched on?' },
      body: {
        zh: '<p>开关关着时，这个范围继续用旧流程，下面的设置可以先改好。打开并保存后，新开始的批次就按字段生成。</p>',
        en: '<p>While the switch is off, this scope keeps the old flow and you can prepare the settings. Once switched on and saved, new batches are written field by field.</p>',
      },
    },
    {
      section: SEC.field, target: '#fields .fcard',
      title: { zh: '字段的设置和来源', en: 'A field’s settings and where they come from' },
      body: {
        zh: '<p>上面三项并排：是否生成、调用次数、是否附类目偏好。下面是 Call 1（规划）和 Call 2（写作）两组设置；字段名、Call 1、Call 2 的标题都可以点一下收起或展开。选「1 次调用」时只有一组。</p><p>每一项下面写着来源：「继承自 …」是上层的值，点「在这一层改」才会在这里覆盖；「本层设置」可以「恢复继承」。</p>',
        en: '<p>The first three sit side by side: whether it is written, the number of calls, and whether category preferences are attached. Below are the Call 1 (plan) and Call 2 (write) groups; click the field name or either heading to fold or unfold it. With 1 call there is a single group.</p><p>Each setting says where it comes from: “inherited from …” is a value from above; “change at this level” overrides it here, and a value set here can “inherit again”.</p>',
      },
    },
    {
      section: SEC.field, target: '#fields .fcard',
      title: { zh: '套装怎么读', en: 'How a set is read' },
      body: {
        zh: '<p>单品和套装共用同一套设置，不用给套装另设一套。套装主型号会多读到 <code>set_pieces</code>（每个组件的型号、品类、数量和属性）：在「读哪些资料」里勾上它，指令里写「当提供了 set_pieces 时……」。</p><p>套装如果 ERP 里 Bullet Point 2 是空的，它的空字段（特点、面料、尺寸等）会变成按组件列的 JSON，例如 <code>{"5919S": "Textured", "5919-71B": ""}</code>，空字符串表示该组件没有。读取时现算，不存进数据库。</p>',
        en: '<p>Singles and sets share one set of settings; there is no separate setup for sets. A set master also reads <code>set_pieces</code> (each component’s model, item type, quantity and attributes): tick it under “which data to read” and write “when set_pieces is supplied …” in the instructions.</p><p>If a set has an empty Bullet Point 2 in the ERP, its empty fields (bullet points, fabric, size …) become a JSON with one entry per component, e.g. <code>{"5919S": "Textured", "5919-71B": ""}</code>; an empty string means that piece has none. Worked out when read, never stored.</p>',
      },
    },
    {
      section: SEC.field, target: '.preview-in',
      title: { zh: '查看：模型实际收到什么', en: 'View: what the model actually gets' },
      body: {
        zh: '<p>右边按调用顺序拼出完整的指令：选择规则、品牌语气、这一格共用、字段自己的指令、类目偏好，颜色表示来自哪里。</p>',
        en: '<p>The panel assembles the full instructions in call order: selection rules, brand voice, shared cell rules, the field’s own instructions and category preferences; colours show where each part comes from.</p>',
      },
    },
    {
      section: SEC.field, target: '#pvMode',
      title: { zh: '测试：真的跑一个型号', en: 'Test: really run one model' },
      body: {
        zh: '<p>切到「测试」，填一个型号，选「草稿」或「已发布」，点「测试」：真的跑这个型号，看每个字段会写出什么。选「草稿」时会带上你还没保存的改动，但只是临时用，<b>不会保存</b>，也不用先保存。类目取这个产品自己的。</p>',
        en: '<p>Switch to “Test”, enter a model number, pick “Draft” or “Published” and press “Test”: it really runs that model so you can see what each field would write. “Draft” includes your unsaved edits, but only temporarily: <b>nothing is saved</b> and you do not need to save first. The category is the product’s own.</p>',
      },
    },
    {
      section: SEC.mods, target: '#selForm', enter: () => show('sel'),
      title: { zh: '选择规则', en: 'Selection rules' },
      body: {
        zh: '<p>「通用」写所有平台一样的部分，平台里只写它自己的挑选重点。两段都会用上，通用在前。</p>',
        en: '<p>“General” holds what is the same everywhere; a marketplace adds only its own priorities. Both are used, general first.</p>',
      },
    },
    {
      section: SEC.mods, target: '#bvForm', enter: () => show('voice'),
      title: { zh: '品牌语气', en: 'Brand voice' },
      body: {
        zh: '<p>每个平台的买家、语气、规则和写作风格。平台空着的项沿用「Homelegance 通用」。</p>',
        en: '<p>Each marketplace’s shopper, sound, rules and writing style. Items left empty use “Homelegance general”.</p>',
      },
    },
    {
      section: SEC.mods, target: '#prefForm', enter: () => show('pref'),
      title: { zh: '类目偏好', en: 'Category preferences' },
      body: {
        zh: '<p>所有平台共用。优先卖点、关键词和类目写作重点，下层的会加在上层后面，只在产品资料里真的有时才用。</p>',
        en: '<p>Shared by every marketplace: preferred features, keywords and category guidance. Lower levels add to the levels above; used only when the product data really has it.</p>',
      },
    },
    {
      section: SEC.end, target: '#actbar', enter: () => show('fields'),
      title: { zh: '保存、发布、回滚', en: 'Save, publish, roll back' },
      body: {
        zh: '<p>这排按钮在每个标签页都在最上面。<b>保存</b>只存进草稿，不影响正在生成的内容。<b>发布</b>把草稿变成正式规则：可以勾选只发布某个平台、或「共用部分」（Global 规则、通用选择规则和品牌语气、类目偏好），每个范围有自己的版本；新开始的批次马上用。<b>回滚</b>先选范围，再选它以前发布过的版本。</p><p>editor 账号只能查看和测试，看不到保存、发布、回滚。</p>',
        en: '<p>These buttons stay at the very top on every tab. <b>Save</b> only stores the draft and does not touch what is being generated. <b>Publish</b> turns the draft into the published rules: tick just one marketplace, or the “Shared part” (Global rules, general selection rules and brand voice, category preferences); each scope has its own version, and new batches use it at once. <b>Rollback</b> asks for a scope first, then one of that scope’s earlier versions.</p><p>Editor accounts can only view and test; they do not see Save, Publish or Rollback.</p>',
      },
    },
  ]
}
