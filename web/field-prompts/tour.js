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
        zh: '<p>一次看一个字段。绿点 = 这个范围会生成它，灰点 = 不生成。「这一格共用」放这一格所有字段都要的东西，比如套装品类的 SET 规则和总开关。</p>',
        en: '<p>One field at a time. Green dot = written in this scope, grey = not. “Shared in this cell” holds what every field of the cell needs, such as a set item type’s SET rules and the switch.</p>',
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
        zh: '<p>每一项下面写着来源：「继承自 …」是上层的值，点「在这一层改」才会在这里覆盖；「本层设置」可以「恢复继承」。</p><p>选「2 次调用」时有 Call 1（规划）和 Call 2（写作）两组设置；选「1 次」只有一组。</p>',
        en: '<p>Each setting says where it comes from: “inherited from …” is a value from above; “change at this level” overrides it here, and a value set here can “inherit again”.</p><p>With 2 calls there is a Call 1 (plan) and a Call 2 (write) group; with 1 call only one.</p>',
      },
    },
    {
      section: SEC.field, target: '.preview-in',
      title: { zh: '模型实际收到什么', en: 'What the model actually gets' },
      body: {
        zh: '<p>右边按调用顺序拼出完整的指令：选择规则、品牌语气、这一格共用、字段自己的指令、类目偏好，颜色表示来自哪里。</p>',
        en: '<p>The panel assembles the full instructions in call order: selection rules, brand voice, shared cell rules, the field’s own instructions and category preferences; colours show where each part comes from.</p>',
      },
    },
    {
      section: SEC.field, target: '#viewTog',
      title: { zh: '总览：哪里改过', en: 'Overview: what changed where' },
      body: {
        zh: '<p>按类目 × 字段的表格看这个平台在哪些格子改过东西，点格子直接跳去编辑。</p>',
        en: '<p>A category × field table of where this marketplace changes something; click a cell to edit it.</p>',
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
      section: SEC.end, target: '#save', enter: () => show('fields'),
      title: { zh: '保存', en: 'Save' },
      body: {
        zh: '<p>改动先留在页面上，点「保存」才写进系统，一次保存是一个整体。打开或关闭正式平台的开关时会先让你确认。</p><p>editor 账号只能查看，看不到这个按钮。</p>',
        en: '<p>Changes stay on the page until you Save; one save is written as a whole. Switching a production marketplace on or off asks you to confirm first.</p><p>Editor accounts only view and do not see this button.</p>',
      },
    },
  ]
}
