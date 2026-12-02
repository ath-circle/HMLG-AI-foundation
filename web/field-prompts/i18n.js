/* Field Prompt Manager · English.
   The page is written in Chinese; in English mode every text node and placeholder/title the page renders is
   translated here, longest phrase first (dynamic texts are built from these pieces, e.g. "本层改了 6 项").
   Content people write (prompt texts, rules, tags, the preference JSON) is never touched: anything inside
   .readv, .txt, pre, .tag, textarea, input, .chain .v or [data-noi18n] is skipped. */
(function () {
  const D = {
    // top bar / navigation
    '字段 Prompt 管理 · Homelegance PIM Platform': 'Field Prompt Manager · Homelegance PIM Platform',
    '字段 Prompt 管理': 'Field Prompt Manager', '← 首页': '← Home', '回到首页': 'Back to home',
    '字段 Prompt': 'Field Prompts', '共用模块': 'Shared modules',
    '选择规则 Selection Rules': 'Selection Rules', '品牌语气 Brand Voice': 'Brand Voice', '类目偏好 Preference': 'Category Preferences',
    '只读 · editor': 'Read only · editor', '撤销全部': 'Undo all', '保存': 'Save', '保存中…': 'Saving…', '退出': 'Sign out',
    '处未保存': 'unsaved changes', '使用说明': 'Guide', '导览': 'Tour', '按步骤带你认识这个页面': 'A guided walk through this page',
    '完整的使用说明': 'The full guide', '字段：': 'Field:',
    // side bar
    '平台 Marketplace': 'Marketplace', '类目 Category › 品类 Item type': 'Category › Item type', '搜索类目 / 品类…': 'Search categories / item types…',
    '底稿': 'base', '已启用': 'on', '旧流程': 'old flow', 'Default（所有类目）': 'Default (all categories)', 'ALL（所有类目）': 'ALL (all categories)',
    '所有平台的默认': 'Default for every marketplace',
    // scope head / banner
    '编辑': 'Edit', '总览：哪里改过': 'Overview: what changed where',
    '这是最底层：这里写的就是所有平台、所有类目的默认值。': 'This is the bottom layer: what you write here is the default for every marketplace and category.',
    '在这里改的只影响': 'Changes here only affect', '下面的所有类目': ' and all its categories',
    '；没改的项从上一层继承。': '; anything not changed here is inherited from the layer above.',
    '没改的项沿用 Global': 'unchanged items use Global',
    '已启用字段 Prompt。': 'Field prompts are on.', '这个范围的产品按下面的字段一个个生成。': 'Products in this scope are written field by field, as set up below.',
    '（开关来自': '(switch set at', '这里还在用旧流程': 'This scope still uses the old flow',
    '（一行 Prompt 一次生成整套）。下面的设置可以先改好，打开开关后才生效。': ' (one prompt row writes everything in one go). You can prepare the settings below; they take effect once the switch is on.',
    '在这一层打开': 'Turn on at this level', '已在这一层打开，点「保存」后生效': 'Turned on at this level — takes effect when you save',
    '只显示本层改过的设置': 'Only show settings changed at this level',
    '这一层什么都没改，全部继承。取消勾选「只显示本层改过的设置」查看全部。': 'Nothing is changed at this level; everything is inherited. Untick “Only show settings changed at this level” to see all.',
    // field cards
    '这一格共用': 'Shared in this cell', '标题': 'Title', '描述': 'Description', '卖点': 'Bullets', '属性和审核标记': 'Attributes & review flags',
    '生成': 'on', '不生成': 'off', '全部继承': 'all inherited', '本层改了': 'changed here:', '项': '',
    '这一层不生成这个字段': 'This field is not written at this level', '（没有写作指令）': '(no writing instructions)',
    '本层没有改过的设置。': 'No settings changed at this level.',
    '总开关和各项默认值（模型、读哪些资料等）。选择规则和品牌语气在各自的页面按平台写；这里只放这一格特有、所有字段都要的规则，例如套装品类的「SET 规则」。':
      'The switch and the defaults (models, which data to read…). Selection rules and brand voice are written per marketplace on their own pages; here goes only what this cell adds for every field, e.g. the SET rules of a set item type.',
    'Amazon 专用，其他平台关闭': 'Amazon only; off elsewhere',
    'Product description（Overstock 之后套 HTML 模板）': 'Product description (Overstock wraps it in its HTML template)',
    'Wholesale 专用：1 次调用，出筛选属性和 status / review_flags，不出文案。': 'Wholesale only: one call that returns the filter attributes and status / review_flags, no copy.',
    '#所有字段的 Call 1 都加（在字段规划指令之前）': 'Added to every field’s Call 1 (before the field’s plan instruction)',
    '#所有字段的 Call 2 都加（在字段写作指令之前）': 'Added to every field’s Call 2 (before the field’s writing instruction)',
    '所有字段的 Call 1 都加（在字段规划指令之前）': 'Added to every field’s Call 1 (before the field’s plan instruction)',
    '所有字段的 Call 2 都加（在字段写作指令之前）': 'Added to every field’s Call 2 (before the field’s writing instruction)',
    'Call 1 · 规划': 'Call 1 · Plan', 'Call 2 · 写作': 'Call 2 · Write', '唯一一次调用 · 直接从资料写': 'Single call · writes straight from the data',
    // settings keys
    '在这个范围启用字段 Prompt': 'Use field prompts in this scope', '总开关。关着时这里继续用旧的「一次生成整套」。': 'The switch. While off, this scope keeps the old one-call prompt.',
    '生成这个字段': 'Write this field', '关掉后，这一层和下面都不生成它。': 'Off: not written at this level or below.',
    '调用次数': 'Calls', '2 次：这个字段先用自己的 Call 1 规划，再用 Call 2 写。1 次：直接读产品资料写。': '2 calls: the field plans with its own Call 1, then writes with Call 2. 1 call: writes straight from the product data.',
    '2 次（先规划再写）': '2 calls (plan, then write)', '1 次（直接写）': '1 call (write directly)',
    '规划指令': 'Planning instructions', 'Call 1 的要求：这个字段要从资料里挑什么、怎么组织。': 'What Call 1 picks from the data for this field, and how to organise it.',
    '规划输入模板': 'Planning input template', '怎么把产品资料交给 Call 1。': 'How the product data is handed to Call 1.',
    '规划模型': 'Planning model', '规划读哪些资料': 'Facts read for planning', '规划读哪些属性': 'Attributes read for planning', '规划时看产品图': 'Photo for planning',
    'ERP 里的 Fact 字段。': 'Fact fields from the ERP.', 'Attribute 字段（尺寸、材质等）。': 'Attribute fields (size, material…).',
    '写作指令': 'Writing instructions', '给模型的要求。只写这一层要补充或改掉的。': 'What the model must do. Write only what this level adds or changes.',
    '输入模板': 'Input template', '2 次时 {content_plan} = 这个字段自己的规划；1 次时填产品资料。': 'With 2 calls {content_plan} is this field’s own plan; with 1 call the product data is filled in.',
    '写作模型': 'Writing model', '输出上限 (token)': 'Output limit (tokens)',
    '读哪些产品资料': 'Facts to read', '读哪些属性': 'Attributes to read', '1 次调用时直接读的 Fact 字段。': 'Fact fields read directly in the single call.',
    '1 次调用时直接读的 Attribute 字段。': 'Attribute fields read directly in the single call.', '看产品图': 'Product photo',
    '附上类目偏好': 'Attach category preferences', '把类目偏好 JSON 放在每次调用指令的最后（后台按产品的类目自动匹配）。': 'Put the category preference JSON last in each call’s instructions (matched to the product’s category automatically).',
    '条数': 'Count', '卖点要几条。写 5 = 正好 5 条；4-6 = 范围（也可以只写 4- 或 -6）；auto = 不限，由模型按资料决定。': 'How many bullets. 5 = exactly 5; 4-6 = a range (4- or -6 also work); auto = no limit, the model decides from the data.', '长度目标': 'Length target', '只写进指令给模型参考，不会自动检查。': 'Given to the model as a target; not checked automatically.',
    '不看': 'never', '只第一次': 'first try only', '每次都看': 'every time', '开': 'on', '关': 'off', '未设置': 'not set',
    '用户消息 = 这个字段的规划（JSON），原样发送，没有别的固定文字。': 'User message = this field’s plan (JSON), sent as it is, with no other fixed text.',
    '用户消息 = 下面勾选的资料和属性，一行一项「名称: 值」，没有别的固定文字。': 'User message = the facts and attributes ticked below, one “name: value” line each, with no other fixed text.',
    '用户消息 · 自动生成（这个字段的规划，原样）': 'User message · generated automatically (this field’s plan, as it is)',
    '用户消息 · 自动生成（勾选的资料和属性，一行一项，没有别的文字）': 'User message · generated automatically (the ticked facts and attributes, one per line, no other text)',
    '直接取自 ERP 的这一列': 'Taken straight from this ERP column', '从 ERP 的文字里解析出来': 'Read out of ERP text',
    '读取时根据 ERP 的套装结构算出来': 'Worked out when read, from the ERP set structure', '来自单独的表，不是 ERP 的列': 'Comes from its own table, not an ERP column',
    '来自 New Arrival / New Template 导入，不是 ERP': 'From the New Arrival / New Template import, not ERP',
    '旧数据，现在没有 ERP 列在更新它': 'Old data; no ERP column updates it now', '系统自己推导，ERP 没有对应的列': 'Worked out by the system; ERP has no matching column',
    '目前没有任何来源在填，选了也是空的': 'Nothing fills it at the moment, so ticking it gives an empty value',
    '最少字符': 'min characters', '最多字符': 'max characters', '每条最多字符': 'max characters per bullet',
    // provenance
    '本层设置': 'set here', '覆盖了上一层的值': 'overrides the layer above', '恢复继承': 'inherit again', '清空': 'clear',
    '继承自': 'inherited from', '· 通用规则': '· shared cell', '在这一层改': 'change at this level', '上面都没设': 'not set above', '在这一层设置': 'set at this level',
    '平台规则': 'marketplace rule', '长度、条数这类平台硬规则：平台的值优先于类目的值': 'Hard marketplace rules such as length and count: the marketplace’s value beats a category’s',
    '+ 添加…': '+ add…', '去掉': 'remove',
    '平台规则：先看平台（Wayfair 等）再看 Global，同一平台里品类 > 类目 > Default。所以类目设的长度不会压过平台自己的限制。': 'Marketplace rule: the marketplace (Wayfair…) comes before Global, then item type > category > Default within it, so a category’s length never overrides the marketplace’s own limit.',
    '内容设置：品类 > 类目 > Default，同一层里平台的值优先于 Global。': 'Content setting: item type > category > Default; at the same level the marketplace beats Global.',
    '没有任何一层设置了这一项。': 'No layer sets this.',
    // overview
    '下的类目': ' — categories', '数字 = 这一格在这个平台上改了几项；「关」= 在这里关掉了这个字段；「·」= 全部继承。只列出改过东西的品类。点格子跳去编辑。':
      'Number = settings changed in that cell for this marketplace; “off” = the field is switched off there; “·” = all inherited. Only item types with changes are listed. Click a cell to edit it.',
    // preview
    '模型实际收到的指令': 'What the model receives', '按当前范围把三层合起来之后的结果。颜色 = 来自哪里。': 'The three layers combined for the current scope. Colour = where it comes from.',
    '2 次调用：这个字段自己的 Call 1 → Call 2': '2 calls: this field’s own Call 1 → Call 2', '1 次调用：直接从产品资料写': '1 call: writes straight from the product data',
    'Call 2 · 写作（读 Call 1 的结果）': 'Call 2 · Write (reads Call 1’s result)',
    '选择规则': 'Selection rules', '品牌语气': 'Brand voice', '类目偏好': 'Category preferences',
    '（「选择规则」页）': '(Selection Rules page)', '（「品牌语气」页）': '(Brand Voice page)',
    '这一格共用（如套装规则）': 'Shared in this cell (e.g. set rules)', '这一格共用（如套装写法）': 'Shared in this cell (e.g. set copy rules)',
    '这个字段的规划指令': 'This field’s planning instructions', '这个字段的写作指令': 'This field’s writing instructions', '这个字段的指令': 'This field’s instructions',
    '字段 Fields': 'Fields', '类目偏好预览：': 'Category preference preview: ', '（不选）': '(none)',
    '生成时按产品的类目自动加在这里；在右上角选一个类目可以预览。': 'Added here automatically by the product’s category when generating; pick a category at the top right to preview.',
    '这个类目没有偏好。': 'This category has no preference.',
    '顺序：字段指令 → 选择规则（仅 2 次）→ 品牌语气 → 类目偏好': 'Order: field instruction → selection rules (2 calls only) → brand voice → category preference',
    '自动加的一句': 'Added automatically', '类目偏好 JSON · 放在指令最后': 'Category preference JSON · last in the instructions',
    '这个字段关掉了类目偏好。': 'Category preferences are off for this field.', '这个范围没有偏好。': 'No preferences in this scope.',
    '这个范围不生成这个字段。': 'This field is not written in this scope.', '（还没写）': '(not written yet)',
    '模型': 'Model', '资料': 'Facts', '属性': 'Attributes', '看图': 'Photo',
    '青 = 选择规则　紫 = 品牌语气　蓝 = 这一格共用（套装规则等）　橙 = 这个字段自己的指令　绿 = 类目偏好（Call 1 和 Call 2 都附）。字段指令按「最具体的那层」整段生效，不会拼接各层。':
      'Teal = selection rules · Purple = brand voice · Blue = shared in this cell (set rules…) · Orange = this field’s own instructions · Green = category preferences (attached to Call 1 and Call 2). A field’s instructions come whole from the most specific layer; layers are not joined.',
    // selection rules page
    '通用（所有平台）': 'General (all marketplaces)', '通用': 'General', '已写': 'written', '空': 'empty',
    '「通用」写所有平台都一样的部分（角色、总原则），平台里只写它自己的挑选重点。两段都会用上：通用在前，平台在后。': '“General” holds what is the same for every marketplace (role, principles); each marketplace adds only its own priorities. Both are used: general first, then the marketplace.',
    '放进 Call 1 的样子': 'As it goes into Call 1', '每个字段的 Call 1（规划）最前面都是这一段；1 次调用的字段也会带上。': 'This leads every field’s Call 1 (planning); single-call fields get it too.',
    '所有平台共用，放在最前面。': 'Shared by every marketplace, placed first.', '只写这个平台自己的挑选原则；通用那段会自动放在前面。': 'Write only this marketplace’s own selection principles; the general part is put in front automatically.',
    '告诉模型从产品资料里优先挑什么。各字段自己挑什么（标题挑哪些词、卖点挑几条）写在「字段 Prompt」里。': 'Tells the model what to pick first from the product data. What each field picks (title words, number of bullets) belongs on Field Prompts.',
    '自由文字，可以用 # 标题分段': 'Free text; use # headings for sections',
    // brand voice page
    'Homelegance 通用': 'Homelegance general', '「Homelegance 通用」是所有平台的底稿；平台里空着的项沿用通用的写法。': '“Homelegance general” is the base for every marketplace; items a marketplace leaves empty use the general wording.',
    '放进 Prompt 的样子': 'As it goes into the prompt', '这一段会放在这个平台每个字段指令的最前面。': 'This leads every writing call of this marketplace.',
    '品牌 / 定位': 'Brand / positioning', '这个平台上用哪个品牌、是什么定位': 'Which brand on this marketplace, and its positioning',
    '买家': 'Shopper', '谁在买、怎么逛；回车添加': 'Who buys and how they shop; Enter to add', '目标': 'Goal', '一句话': 'One sentence',
    '平台看重': 'Marketplace rewards', '平台的算法 / 运营奖励什么': 'What the marketplace’s ranking / team rewards', '重点强调': 'Emphasize',
    '语气': 'Sound', '读起来是什么感觉': 'How it should read', '规则 / 不要': 'Rules / don’ts', '写作风格': 'Writing style',
    '自由文字：段落结构、人称、不要怎样写': 'Free text: structure, voice, what to avoid', '空着时用通用：': 'Empty → uses general: ',
    '所有平台的底稿。平台页面里空着的项会用这里的写法。': 'The base for every marketplace. Items left empty on a marketplace use this wording.',
    '只填和通用不一样的地方；空着 = 沿用「Homelegance 通用」。': 'Fill in only what differs from the general voice; empty = uses “Homelegance general”.',
    '(本层)': '(this level)', '这一层改了': 'changed here:', '只写这一层要补充或改掉的要求…': 'Write only what this level adds or changes…',
    '+ 输入后回车': '+ type, then Enter', '例如：': 'e.g. ', '例如:': 'e.g. ',
    '青 = 选择规则　紫 = 品牌语气　蓝 = 这一格共用（套装规则等）　橙 = 这个字段自己的指令　绿 = 类目偏好（Call 1 和 Call 2 都附）。': 'Teal = selection rules · Purple = brand voice · Blue = shared in this cell (set rules…) · Orange = this field’s own instructions · Green = category preferences (attached to Call 1 and Call 2).',
    '2 次调用': '2 calls', '1 次调用': '1 call',
    '回滚': 'Rollback', '回到以前发布过的某个版本': 'Go back to a version published earlier', '发布': 'Publish', '查看': 'View', '测试': 'Test',
    '保存并测试': 'Save & test', '型号，例如 1198BP-1': 'Model number, e.g. 1198BP-1', '总览': 'Overview', '未使用 +': 'Unused +', '收起': 'Collapse',
    '这个范围不生成的字段': 'Fields not written in this scope', '按类目 × 字段看这个平台在哪些格子改过东西': 'See which cells this marketplace changes, by category × field',
    '处草稿未发布': 'unpublished draft changes', '已是最新': 'up to date', '字段：': 'Field: ',
    '发布到正式': 'Publish', '这次改了什么（选填）': 'What changed (optional)', '回滚到以前的版本': 'Roll back to an earlier version', '回滚到这个': 'Roll back to this',
    '当前': 'current', '关闭': 'Close', '起点': 'start',
    '草稿里有': 'The draft has', '条字段规则、': 'field rules, ', '条选择规则、': 'selection rules, ', '条品牌语气、': 'brand voices, ', '条类目偏好没有发布。发布后，': 'category preferences not yet published. After publishing, ',
    '新开始的批次': 'new batches', '马上用这套规则（会生成 v': ' use these rules at once (this makes v', '这些平台会': 'These marketplaces will ', '改用字段 Prompt': 'switch to field prompts',
    '选一个版本，把它的整套规则恢复成正式规则和草稿。回滚本身也会记成一个新版本，所以随时还能再回来。': 'Pick a version to restore its whole rule set as the published rules and the draft. A rollback is recorded as a new version, so you can always come back.',
    '回滚到 v': 'Roll back to v', '？': '? ', '正式规则和草稿都会换成 v': 'The published rules and the draft will both become v', '的内容，': ' content, ', '马上用它。现在草稿里没有发布的改动会丢掉。': 'use it at once. Unpublished draft changes will be lost.',
    '填一个型号，点「保存并测试」。': 'Enter a model number and press “Save & test”.', '用的是草稿里的规则；类目取这个产品自己的。': 'It uses the draft rules; the category is the product’s own.',
    '正在跑': 'Running', '大约 30–60 秒': 'About 30–60 seconds', '用了产品图': 'Product photo used', '没有产品图': 'No product photo', '规划结果': 'Plan',
    '先填一个型号': 'Enter a model number first', '先在左边选一个平台（不是 Global）': 'Pick a marketplace on the left first (not Global)',
    '已保存到草稿（': 'Saved to draft (', '）· 点「发布」才会用在生成上': ') · press Publish for it to be used in generation', '已发布 v': 'Published v', '已回滚，现在是 v': 'Rolled back, now v',
    '没能发布：': 'Could not publish: ', '没能回滚：': 'Could not roll back: ', '没能读取版本：': 'Could not read the versions: ',
    '查看：按当前范围把几层合起来之后，模型实际收到的指令。': 'View: the instructions the model receives, with the layers combined for the current scope.',
    '字段指令按「最具体的那层」整段生效，不会拼接各层。': 'A field’s instructions come whole from the most specific layer; layers are not joined.',
    '测试：用草稿里的规则，真的跑一个型号，看每个字段会写出什么。不会存任何东西。': 'Test: really runs one model with the draft rules and shows what each field would write. Nothing is stored.',
    '旧流程': 'old flow', '看上层的值': 'see layer above', '已启用字段 Prompt': 'Field prompts on',
    '这个范围还在用旧的「一行 Prompt 一次生成整套」。下面的设置可以先改好，打开开关后才生效。': 'This scope still uses the old one-row, one-call prompt. You can prepare the settings below; they take effect once the switch is on.',
    '这个范围的产品按下面的字段一个个生成。开关来自 ': 'Products in this scope are written field by field as set below. The switch comes from ',
    '在这里改的只影响 ': 'Changes here only affect ', '按当前范围把几层合起来之后的结果。': 'The layers combined for the current scope.',
    '数字 = 本格改了几项　关 = 已关掉　· = 全部继承　（点格子去编辑）': 'Number = settings changed in the cell · off = switched off · · = all inherited (click a cell to edit)',
    '所有平台共用，放在最前面。告诉模型从产品资料里优先挑什么。各字段自己挑什么（标题挑哪些词、卖点挑几条）写在「字段 Prompt」里。': 'Shared by every marketplace and placed first. Tells the model what to pick first from the product data. What each field picks (title words, number of bullets) belongs on Field Prompts.',
    '只写这个平台自己的挑选原则；「通用」那段会自动放在前面，两段都会用上。': 'Write only this marketplace’s own selection principles; the “General” part is put in front automatically and both are used.',
    '所有平台的底稿。平台页面里空着的项会用这里的写法。品牌语气只管定位、表达和重点；字数、条数这类格式规则在「字段 Prompt」里按平台设。': 'The base for every marketplace; items left empty on a marketplace use this wording. Brand voice covers positioning, expression and emphasis only; format rules such as length and count live on Field Prompts.',
    '这一段会放在这个平台每个字段写作指令的最前面。': 'This leads every writing call of this marketplace.',
    '所有平台共用。这一小段会附在每次调用的输入里，意思是「如果产品资料里有，就优先写」。': 'Shared by every marketplace. Attached to every call’s input, meaning “if the product data has it, write it first”.',
    '合并了：': 'Merged: ', '。重复的条目只留一次。': '. Duplicates are kept once.',
    '自定': 'custom', '全沿用': 'all general', '这个平台全部改回沿用通用': 'Reset this marketplace to the general voice',
    '品牌语气只管定位、表达和重点。字数、条数这类格式规则在「字段 Prompt」里按平台设。': 'Brand voice covers positioning, expression and emphasis only. Format rules such as length and count live on Field Prompts.',
    '沿用通用的项：': 'Using the general voice: ', '（还没写品牌语气）': '(no brand voice yet)',
    // preferences page
    '附进 Prompt 的 JSON': 'JSON attached to the prompt', '所有平台共用。这一小段会附在 Call 1（内容规划）的输入里，只是「如果资料里有，就优先写」。': 'Shared by every marketplace. Attached to the calls’ input as “if the data has it, write it first”.',
    '对所有类目都生效。': 'Applies to every category. ', '这里写的会': 'What you write here is ', '加在': 'added after', '上层（': 'the layers above (', '）的后面，不会覆盖。': '), never replacing them. ',
    '只在产品资料里真的有时才用。': 'Used only when the product data really has it.', '带上上层的偏好': 'Include the layers above',
    '优先卖点 Preferred features': 'Preferred features', '一条一个卖点，越靠前越重要，AI 会按这个顺序优先写。这一层写的排在上层的前面。点 ‹ 往前移一位。「A ≠ B」= 要分清；「(meaning: …)」= 给模型解释术语': 'One point each; the earlier, the more important, and the AI favours them in this order. Points written at this level come before those from the levels above. Press ‹ to move one up. “A ≠ B” = keep apart; “(meaning: …)” = explains a term to the model', '往前移一位（更重要）': 'Move one earlier (more important)',
    
    '还没有': 'none yet', '添加': 'Add', '优先关键词 Preferred keywords': 'Preferred keywords', '买家真实搜索词；回车添加': 'Real shopper search terms; Enter to add',
    '不当卖点 Not selling points': 'Not selling points',
    '每行一条。告诉模型：这些太普通或太差，不要当作卖点来写（产品资料里有也不要拿来当亮点）。上层的也会一起带上': 'One per line. Tells the model these are too ordinary or weak to present as selling points (even when the product data has them). The layers above are included too',
    '例如：LVL、MDF、No Veneer 不应自动作为销售卖点': 'e.g. LVL, MDF, No Veneer should not be used as selling points',
    '类目写作重点 Category guidance': 'Category guidance', '自由文字：这类产品该先讲什么；上层的也会一起带上': 'Free text: what to lead with for this kind of product; the layers above are included too',
    '来自': 'from', '这里没有任何偏好，不附 JSON。': 'No preferences here; no JSON is attached.', '合并了：': 'Merged: ', '。重复的条目只留一次。': '. Duplicates are kept once.',
    '这一层写了': 'written here:', '条': '',
    // save / dialogs / toasts
    '确认切换正式平台': 'Confirm switching a production marketplace', '保存后，下面的平台': 'After saving, these marketplaces ',
    '马上改用字段 Prompt': 'switch to field prompts at once', '（新开始的批次生效）：': ' (for batches started from now on):',
    '回到旧的一次生成': 'go back to the old one-call prompt', '随时可以在这里关回去。': 'You can switch back here at any time.',
    '取消': 'Cancel', '确认并保存': 'Confirm and save', '已保存': 'Saved', '处': 'changes', '没能保存：': 'Could not save: ',
    '已撤销所有未保存的改动': 'All unsaved changes undone', '正在读取…': 'Loading…', '没能打开': 'Could not open',
    '，': ', ', '：': ': ', '、': ', ', '）': ')', '（': ' (', '。': '. ',
    '导出 CSV': 'Export CSV', '把全部 prompt 和设置导出成一个 CSV（字段规则、选择规则、品牌语气、类目偏好；是页面上现在的草稿，包括还没保存的改动）': 'Export every prompt and setting to one CSV (field rules, selection rules, brand voice, category preferences; the draft as shown on the page, unsaved edits included)',
    '已导出 ': 'Exported ', ' 行': ' rows',
    // sql/145: publish / roll back per marketplace and for the shared part; test without saving
    '共用部分': 'Shared part', '共用 v': 'Shared v', '处未发布': 'unpublished', '其他平台 ': 'Other marketplaces ',
    '把一个范围（某个平台或共用部分）回到它以前发布过的版本': 'Put one scope (a marketplace or the shared part) back to a version it published earlier',
    '只存到草稿，不影响正在生成的批次': 'Saves to the draft only; running batches are not affected',
    '把草稿发布到正式；可以只发布某一个平台或共用部分': 'Publish the draft; you can publish just one marketplace or the shared part',
    '草稿': 'Draft', '已发布': 'Published', '草稿，加上你还没保存的改动（只临时用，不会保存）': 'The draft plus your unsaved edits (used temporarily, never saved)',
    '现在已发布的规则': 'The rules published now',
    '用的是已发布的规则': 'Uses the published rules', '用的是草稿 + 你还没保存的改动（只临时用，没有保存）': 'Uses the draft + your unsaved edits (temporary, nothing was saved)', '用的是草稿': 'Uses the draft',
    '填一个型号，点「测试」。': 'Enter a model number and press “Test”.',
    '可以测草稿（含你没保存的改动，不会保存）或已发布的规则；类目取这个产品自己的。': 'You can test the draft (including your unsaved edits, which are not saved) or the published rules; the category is the product’s own.',
    '测试：真的跑一个型号，看每个字段会写出什么。可以选「草稿」（含你还没保存的改动，只临时用，不会保存）或「已发布」。不会存任何东西。': 'Test: really runs one model and shows what each field would write. Pick “Draft” (includes your unsaved edits, used temporarily, never saved) or “Published”. Nothing is stored.',
    '没有要发布的改动：草稿和已发布的一样': 'Nothing to publish: the draft is the same as the published rules',
    '选择要发布的范围。发布后，': 'Choose what to publish. After publishing, ', '马上用这套规则；每个范围有自己的版本，可以单独回滚。': ' use these rules at once; each scope has its own version and can be rolled back on its own.',
    '条字段规则': ' field rules', '条选择规则': ' selection rules', '条品牌语气': ' brand voices', '条类目偏好': ' category preferences',
    '会改用字段 Prompt': 'Will switch to field prompts', '会回到旧的一次生成': 'Will go back to the old one-call flow',
    '「共用部分」包括 Global 规则、通用的选择规则和品牌语气、类目偏好；发布后': '“Shared part” covers the Global rules, the general selection rules and brand voice, and the category preferences; once published, ',
    '所有平台': 'every marketplace', '都会用到。': ' uses them.',
    '至少选一个要发布的范围': 'Pick at least one scope to publish', '已发布：': 'Published: ', '已回滚：': 'Rolled back: ', ' 现在是 v': ' is now v',
    '选一个范围（某个平台或共用部分），再选它的一个版本，把那个版本的规则恢复成正式规则和草稿。回滚本身也会记成新版本，所以随时还能再回来。其他范围不受影响。': 'Pick a scope (a marketplace or the shared part), then one of its versions, to restore that version’s rules as the published rules and the draft. A rollback is recorded as a new version, so you can always come back. Other scopes are not affected.',
    '的正式规则和草稿都会换成 v': ' published rules and draft will both become v', '回滚到 v': 'Roll back to v',
    '的内容，': ' content, ', '这个范围里现在没有发布的改动会丢掉。': 'Unpublished changes in this scope will be lost. ', '其他平台不受影响。': 'Other marketplaces are not affected.',
    '的共用部分都会变。': ' shared parts will change.',
  };
  const KEYS = Object.keys(D).sort((a, b) => b.length - a.length);
  const CJK = /[　-〿一-鿿＀-￯]/;
  const SKIP = '.readv, .seg-block .txt, pre, .tag, textarea, input, .tres .v, [data-noi18n], .modal-user';

  function tr(s) {
    if (!CJK.test(s)) return s;
    const lead = s.match(/^\s*/)[0], trail = s.match(/\s*$/)[0];
    let t = s.trim();
    if (D[t] !== undefined) return lead + D[t] + trail;
    for (const k of KEYS) if (t.includes(k)) t = t.split(k).join(D[k]);
    return lead + t.replace(/\s{2,}/g, ' ') + trail;
  }
  let on = false, busy = false, ZH_TITLE = '';
  function restore() {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) if (n._zh !== undefined) { n.nodeValue = n._zh; delete n._zh; }
    for (const a of ['placeholder', 'title', 'data-tip']) document.querySelectorAll('[data-zh-' + a + ']').forEach(el => {
      el.setAttribute(a, el.getAttribute('data-zh-' + a)); el.removeAttribute('data-zh-' + a);
    });
    if (ZH_TITLE) document.title = ZH_TITLE;
  }
  function walk(root) {
    if (!on || busy) return;
    busy = true;
    try {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const nodes = [];
      for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n);
      for (const n of nodes) {
        if (!CJK.test(n.nodeValue)) continue;
        const el = n.parentElement;
        if (!el || el.closest(SKIP)) continue;
        if (n._zh === undefined) n._zh = n.nodeValue;   // so switching back to 中 can restore it
        n.nodeValue = tr(n.nodeValue);
      }
      const els = root.querySelectorAll ? [...root.querySelectorAll('[placeholder],[title],[data-tip]')] : [];
      if (root.matches && root.matches('[placeholder],[title],[data-tip]')) els.unshift(root);
      for (const el of els) {
        if (el.closest('[data-noi18n]')) continue;
        for (const a of ['placeholder', 'title', 'data-tip']) {
          const v = el.getAttribute(a);
          if (v && CJK.test(v)) { if (!el.hasAttribute('data-zh-' + a)) el.setAttribute('data-zh-' + a, v); el.setAttribute(a, tr(v)); }
        }
      }
      if (CJK.test(document.title)) { ZH_TITLE = document.title; document.title = tr(document.title); }
    } finally { busy = false; }
  }
  const mo = new MutationObserver(muts => { if (!on) return; for (const m of muts) for (const n of m.addedNodes) walk(n.nodeType === 1 ? n : n.parentNode || document.body); });
  window.FP_I18N = {
    tr,
    set(lang) {
      on = lang === 'en';
      document.documentElement.lang = on ? 'en' : 'zh';
      if (on) { walk(document.body); mo.observe(document.body, { childList: true, subtree: true, characterData: false }); }
      else { mo.disconnect(); restore(); }
    },
    isEn: () => on,
  };
})();
