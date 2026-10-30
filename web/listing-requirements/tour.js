// Guided tour for the Listing Requirements page: the steps, and the sample sheet the tour shows when it is
// started from the list (nothing is saved; app.js puts the page back the way it was when the tour ends).
//
// The engine is the shared /export-template/tour.js. A step is { section, target, title, body, enter, demo }:
//   target   a selector (or a function); a step whose target is not on screen is skipped, which is how the
//            wide-screen-only preview and the side panel drop out on a narrow window
//   enter    puts the page in the state the step needs: edit(step, zone) opens the editor on that step, with the
//            first section's info / avoid box selected when zone is 'info'
// Steps without an enter only exist when the tour starts on the list.
import { blankSheet, parseFormat } from './model.js'

export function demoSheet() {
  const s = blankSheet()
  s.title = 'Sample: Wayfair Seating'
  s.marketplace = 'Wayfair'
  s.taxonomies = ['Seating | Sofas']
  s.brand_voice = 'Warm and plain. No exclamation marks. Never says “perfect”.'
  s.unit_pref = { dim: '"', weight: 'lb', sep: 'x', num: 'Decimals (21.5)', note: '' }
  s.final_format = { type: 'HTML', note: '<b> and <br> allowed', example: '<b>Avery Sofa</b><br>• Seat height: 19 in<br>• Chenille upholstery' }
  const [title, desc, bullets] = s.sections
  title.format = parseFormat('{collection_name} {product_type} with {fabric_type} Upholstery, [AI generated: one style word]')
  title.examples = ['Avery Sofa with Chenille Upholstery, Modern']
  title.info = [{ kind: 'fact', name: 'collection_name' }, { kind: 'attr', name: 'seat_width' }]
  title.avoid = [{ kind: 'custom', name: 'perfect' }]
  title.length = { unit: 'characters', min: '40', max: '80' }
  desc.format = parseFormat('[AI generated: two sentences on comfort and use]')
  desc.examples = ['A deep seat and soft chenille make this sofa easy to settle into.']
  bullets.format = parseFormat('• Seat height: {seat_height}\n• [AI generated: one comfort detail]')
  bullets.examples = ['• Seat height: 19 in\n• Foam cushions keep their shape']
  return s
}

const SEC = {
  list: { zh: '列表页', en: 'The list' },
  s1: { zh: 'Step 1 · 基本信息', en: 'Step 1 · Basics' },
  s2: { zh: 'Step 2 · Format 规则', en: 'Step 2 · Format rules' },
  s3: { zh: 'Step 3 · Final format', en: 'Step 3 · Final format' },
  end: { zh: '保存与导出', en: 'Save & export' },
}

export function makeSteps({ edit }) {
  return [
    /* ---------- the list ---------- */
    {
      section: SEC.list, target: '.lr-tabs',
      title: { zh: '进行中和已归档', en: 'Active and archived' },
      body: {
        zh: '<p>进行中的需求单在第一个标签。归档的表放在第二个标签，保留 30 天后自动删除，期间可以恢复。</p>',
        en: '<p>Live sheets are in the first tab. Archived sheets sit in the second one, are deleted automatically after 30 days, and can be restored until then.</p>',
      },
    },
    {
      section: SEC.list, target: '.lr-bar',
      title: { zh: '搜索、筛选、导出', en: 'Search, filter, export' },
      body: {
        zh: '<p>可以按标题、平台、类目、填表人搜索，也可以按平台筛选。</p><p>勾几行再点「导出所选」，多张表会合成一个 CSV。「导出当前列表」导出的是列表现在显示的这些。</p>',
        en: '<p>Search by title, marketplace, taxonomy or author, or filter by marketplace.</p><p>Tick some rows and use Export selected to get several sheets in one CSV. Export shown exports whatever the list shows right now.</p>',
      },
    },
    {
      section: SEC.list, target: '.lr-list tbody tr:first-child .act',
      title: { zh: '每一行能做什么', en: 'What you can do with a row' },
      body: {
        zh: '<ul><li><b>编辑</b>打开这张表。任何登录的人都能改，所以改之前最好和填表人说一声。</li><li><b>Fork</b>把它复制成一张新草稿，改完再保存。</li><li><b>归档</b>把它从列表里拿走。</li></ul>',
        en: '<ul><li><b>Edit</b> opens the sheet. Anyone signed in can change it, so it is worth telling the author before you do.</li><li><b>Fork</b> copies it into a new draft that you can change and save.</li><li><b>Archive</b> takes it off the list.</li></ul>',
      },
    },
    {
      section: SEC.list, target: '[data-act="new"]',
      title: { zh: '新建一张需求单', en: 'Start a new sheet' },
      body: {
        zh: '<p>点这里新建。接下来的几步会用一张示例表带你看三个 step，示例不会保存。</p>',
        en: '<p>This starts a new sheet. The next steps use a sample sheet to walk through the three steps; nothing in it is saved.</p>',
      },
    },

    /* ---------- step 1 ---------- */
    {
      section: SEC.s1, target: '.lr-stepper', demo: true, enter: () => edit(1),
      title: { zh: '三个 step，随时来回切', en: 'Three steps, in any order' },
      body: {
        zh: '<p>需求单分成基本信息、Format 规则、Final format 三步。点哪个都行，填了一半切走也不会丢。</p><p>步骤前面的 ✓ 表示这一步该填的都填了。点「提交」后，哪一步还有必填没填，按钮上会出现红色数字。</p>',
        en: '<p>A sheet has three steps: Basics, Format rules and Final format. Click any of them at any time; half-filled work stays put.</p><p>A ✓ means that step has everything it needs. After you press Submit, a red number on a step means required fields are still empty there.</p>',
      },
    },
    {
      section: SEC.s1, target: '[data-fold="c1"]', demo: true, enter: () => edit(1),
      title: { zh: '名称、平台和类目', en: 'Name, marketplace and taxonomy' },
      body: {
        zh: '<p>先给这张表起个名字。平台选一个，类目可以多选，用右边的搜索框找。已选的类目会列在平台下面，点 × 去掉。</p><p>带 <b>*</b> 的是提交前必填。每一块的标题都能点开点合。</p>',
        en: '<p>Name the sheet first. Then pick one marketplace and as many taxonomies as the rules apply to; use the search box on the right. What you picked is listed under the marketplace, and × removes one.</p><p>A <b>*</b> marks what is required before you can submit. Every card heading collapses and expands.</p>',
      },
    },
    {
      section: SEC.s1, target: '[data-fold="c2"]', demo: true, enter: () => edit(1),
      title: { zh: 'Brand voice', en: 'Brand voice' },
      body: {
        zh: '<p>用几句话写口吻：温暖还是专业，能不能用感叹号，哪些词绝对不说。</p>',
        en: '<p>A few lines on tone: warm or professional, whether exclamation marks are fine, and any words that must never appear.</p>',
      },
    },
    {
      section: SEC.s1, target: '[data-fold="c3"]', demo: true, enter: () => edit(1),
      title: { zh: '单位与符号偏好', en: 'Unit and symbol preference' },
      body: {
        zh: '<p>尺寸写 " 还是 in，重量写 lb 还是 pounds，20 x 30 里的分隔符用什么，数字用小数还是分数。其他的写在说明里。</p>',
        en: '<p>Inches as " or in, weight as lb or pounds, which symbol sits in 20 x 30, and decimals or fractions. Anything else goes in the note.</p>',
      },
    },

    /* ---------- step 2 ---------- */
    {
      section: SEC.s2, target: '.sec .sec-head', demo: true, enter: () => edit(2),
      title: { zh: '每个 section 一块', en: 'One block per section' },
      body: {
        zh: '<p>默认有 Product Title、Description、Feature Bullets。可以改名、用 ↑ ↓ 换顺序、删除，也可以在最下面加新的 section。</p><p>左边的小箭头能把这一块收起来。</p>',
        en: '<p>Product Title, Description and Feature Bullets are there by default. Rename them, move them with ↑ ↓, remove them, or add new sections at the bottom.</p><p>The small arrow on the left collapses a block.</p>',
      },
    },
    {
      section: SEC.s2, target: '.sec .fmt-row', demo: true, enter: () => edit(2),
      title: { zh: 'Format：由一块块拼成', en: 'Format: built from blocks' },
      body: {
        zh: '<p>格式是按顺序排列的块：<b>{attribute}</b> 会被产品的真实值替换，固定文字原样输出，<b>[AI generated]</b> 交给 AI 写。</p><p>块可以拖动换顺序，× 删除。</p>',
        en: '<p>A format is a row of blocks in order. <b>{attribute}</b> is replaced by the product&#39;s real value, fixed text is printed as is, and <b>[AI generated]</b> is left to the AI.</p><p>Drag a block to reorder it; × removes it.</p>',
      },
    },
    {
      section: SEC.s2, target: '.sec .fmt-add3', demo: true, enter: () => edit(2),
      title: { zh: '三种加块的方式', en: 'Three ways to add a block' },
      body: {
        zh: '<ul><li><b>{attribute}</b>：从下拉里选一个字段。</li><li><b>固定文字</b>：标点、标签、圆点。<b>Enter 可以换行</b>，写多行 bullet 很方便。点「加入」或按 Ctrl+Enter 才会加进去。</li><li><b>[AI generated]</b>：可以写一句备注，告诉 AI 这一段写什么。</li></ul>',
        en: '<ul><li><b>{attribute}</b>: pick a field from the list.</li><li><b>Fixed text</b>: punctuation, labels, bullet marks. <b>Enter starts a new line</b>, which suits multi-line bullets. Press Add or Ctrl+Enter to put it in.</li><li><b>[AI generated]</b>: optionally add a note on what the AI should write there.</li></ul>',
      },
    },
    {
      section: SEC.s2, target: '.sec .ex-item', demo: true, enter: () => edit(2),
      title: { zh: 'Example：至少一个', en: 'Example: at least one' },
      body: {
        zh: '<p>写一个完整的、符合上面格式的例子。可以再加几个，不同风格的例子越多，AI 越容易学对。</p>',
        en: '<p>Write one complete example that follows the format above. Add a few more if you have them; the more examples, the easier it is to get the style right.</p>',
      },
    },
    {
      section: SEC.s2, target: '.sec .two', demo: true, enter: () => edit(2, 'info'),
      title: { zh: 'Info for AI 和 Avoid', en: 'Info for AI and Avoid' },
      body: {
        zh: '<p><b>Info for AI</b>：这一段要用到哪些字段。<b>Avoid</b>：哪些字段、词、短语不能出现。</p><p>点一下框，右边就会出现字段栏。Avoid 还可以自己打字加词，回车加入。</p>',
        en: '<p><b>Info for AI</b> is the fields this section may use. <b>Avoid</b> is the fields, words or phrases that must not show up.</p><p>Click a box and the field panel opens on the right. In Avoid you can also type your own words and press Enter.</p>',
      },
    },
    {
      section: SEC.s2, target: '#side', demo: true, enter: () => edit(2, 'info'),
      title: { zh: 'Fact 和 Attribute 在同一个列表', en: 'Facts and attributes in one list' },
      body: {
        zh: '<p>每个字段下面是一个示例产品的真实值，方便你看出它长什么样。拖进框里，或者点一下就加入。</p><p>字段多的话，用上面的分类按钮（尺寸、材质与颜色……）或搜索缩小范围。输入别的型号并点「载入」，可以换一个产品看值。</p>',
        en: '<p>Under each field is its value on an example product, so you can see what it looks like. Drag a field into the box, or click it.</p><p>With this many fields, narrow the list with the group buttons (Dimensions, Material &amp; color and so on) or the search box. Type another model number and press Load to see a different product.</p>',
      },
    },
    {
      section: SEC.s2, target: '#prev', demo: true, enter: () => edit(2, 'info'),
      title: { zh: '左边的预览', en: 'The preview on the left' },
      body: {
        zh: '<p>每个 format 都用示例产品的真实值填好给你看。绿色是真实值，黄色虚线表示这个产品没有这个值，斜体是 AI 写的部分。</p><p>字数超出你设的范围会变红。窗口太窄时预览会自动隐藏。</p>',
        en: '<p>Each format is filled in with the example product&#39;s real values. Green is a real value, a dotted yellow name means this product has none, and italics mark the part the AI writes.</p><p>The count turns red when it falls outside your range. The preview hides itself on a narrow window.</p>',
      },
    },
    {
      section: SEC.s2, target: '.sec .len', demo: true, enter: () => edit(2, 'info'),
      title: { zh: '长度', en: 'Length' },
      body: {
        zh: '<p>选按字符数还是按单词数，再填最少和最多。两个都可以空着。</p>',
        en: '<p>Choose characters or words, then a minimum and a maximum. Either can be left empty.</p>',
      },
    },
    {
      section: SEC.s2, target: '.sec .sec-extra', demo: true, enter: () => edit(2, 'info'),
      title: { zh: 'Bullet 数量和备注（选填）', en: 'Bullets amount and note (optional)' },
      body: {
        zh: '<p>Feature Bullets 这类 section 可以写要几条 bullet。备注里写上面没覆盖到的要求。两项都不是必填。</p>',
        en: '<p>For a section like Feature Bullets, say how many bullets it needs. Use the note for anything the boxes above do not cover. Neither is required.</p>',
      },
    },
    {
      section: SEC.s2, target: '[data-act="add-sec"]', demo: true, enter: () => edit(2),
      title: { zh: '再加一个 section', en: 'Add another section' },
      body: {
        zh: '<p>平台还有别的文字要写（比如 Care Instructions、SEO Title）就加在这里。</p>',
        en: '<p>If the marketplace needs other text (Care Instructions, an SEO title and so on), add it here.</p>',
      },
    },

    /* ---------- step 3 ---------- */
    {
      section: SEC.s3, target: '[data-fold="c4"]', demo: true, enter: () => edit(3),
      title: { zh: '最后交付的格式', en: 'How the text is delivered' },
      body: {
        zh: '<p>选纯文本、HTML、Markdown 还是其他，在说明里写允许的标签或换行规则。</p><p>最好再贴一段最终交付出来的样子，带上 HTML 标签，这样不用猜。</p>',
        en: '<p>Pick plain text, HTML, Markdown or other, and note which tags or line-break rules are allowed.</p><p>It also helps to paste what the finished text looks like, tags included, so nobody has to guess.</p>',
      },
    },

    /* ---------- save & export ---------- */
    {
      section: SEC.end, target: () => document.querySelector('[data-act="save"]')?.closest('.lr-head') ?? document.querySelector('[data-act="export-cur"]')?.closest('.lr-head'),
      demo: true, enter: () => edit(3),
      title: { zh: '保存、提交、Fork、导出', en: 'Save, submit, fork, export' },
      body: {
        zh: '<ul><li><b>保存草稿</b>随时可以点。</li><li><b>提交</b>会检查必填项，缺什么会列出来，点「Step N」直接跳过去。</li><li><b>Fork</b>复制成新草稿，<b>归档</b>放进归档标签。</li><li><b>导出 CSV</b>每个 section 一行，Info for AI 和 Avoid 里的 fact、attribute 分成不同的列，手写的避开词单独一列。</li></ul>',
        en: '<ul><li><b>Save draft</b> any time.</li><li><b>Submit</b> checks the required fields and lists what is missing; click “Step N” to jump there.</li><li><b>Fork</b> copies it into a new draft, and <b>Archive</b> moves it to the archive tab.</li><li><b>Export CSV</b> gives one row per section, with facts and attributes in separate columns for Info for AI and Avoid, and typed avoid-words in their own column.</li></ul>',
      },
    },
  ]
}
