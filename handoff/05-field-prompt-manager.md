# 05 · Field Prompt Manager（字段规则管理）

> **一句话**：生成文案的"大脑配置"。每个 **平台 × 类目 × 品类 × 字段**（标题/描述/卖点/…）各有一套规则：写什么、读哪些事实、用哪个模型、一次还是两次调用、长度和格式要求。改动先进**草稿**，可在页面里**测试**，满意再**发布**；每次发布都有版本，可**回滚**。
> **改任何文案行为之前先读这一份。**

## 1. 位置

| 项 | 值 |
|---|---|
| 页面 | `https://ai.homelegance.work/field-prompts/`（`web/field-prompts/index.html` + `i18n.js` + `tour.js` + `guide.html`）；首页"Content quality & prompts → Field Prompt Manager" |
| 权限 | **admin 可编辑，editor 只读**，其他角色拒绝（用户的选择） |
| 后端 | Edge Function `field-prompts`（动作 `load` / `save` / `publish` / `versions` / `rollback` / `discard`，薄代理到 SQL） |
| 生成侧 | `listing-api`：`wf2_field_context`（读规则+事实）、`fieldList`/`runField`/`processFieldItem`、动作 `field_test` |
| 表 | 线上：`field_prompt_rules`（183 行：30 条 `*` 共用行 + 153 条字段行；145 行带 `mode`——128 条 plan、17 条 direct——其余 38 行只改开关/个别项、剩下的继承）、`marketplace_selection_rules`（7）、`marketplace_brand_voice`（7）、`taxonomy_preferences`（99）、`compliance_rules`（4）、`field_prompt_scope_versions`（27 条发布历史）；草稿：schema `fp_draft` 里的同名 4 张表 |
| 迁移 | `137`（规则表+解析）、`138`（品牌语气/类目偏好/合规）、`139–142`、`143`（保存）、`144`（草稿/发布/测试）、`145`（按范围发布）、`173–176`（套装） |

## 2. 概念模型

```
范围（scope）:  Global(base) → 平台(Wayfair/Amazon/Home Depot/Overstock/Walmart/Wholesale) → 类目(Bedroom…) → 品类(Beds…)
                                  每一层只写"改了的那几项"，其余自动沿用上一层
字段（field）:  product_name · product_description · feature_bullets · item_highlight(仅 Amazon) · attributes(仅 Wholesale)
               以及特殊行 '*'（"这一格共用"：开关、套装写法、默认模型、默认读哪些资料）
一行规则 = (marketplace_code|null, category|null, item_type|null, field) → settings(JSON)
```

### 2.1 继承规则（`field_rules_resolve(mp, cat, item_type)`）
- 取出对该产品生效的所有行（平台为空=Global 或等于该平台；类目为空或相等；品类行必须同时匹配类目）。
- **逐字段、逐设置项**挑胜者：
  - 内容类设置（指令、模型、读哪些资料…）：**品类 > 类目 > Default**；同一层里**平台行优先于 Global**。
  - **平台硬规则**（`validation`、`items`、`output`、`assembly`、`lookups`，见 `field_rule_platform_keys()`）：**先看平台再看层级**——类目设的长度/条数不会压过平台自己的限制。
- 指令文字**整段**取自最具体的那一层，**不会把几层文字拼起来**（所以在类目层改指令要写完整一段）。
- 每项设置都带"来源标签"（如 `Wayfair / Seating / Default`），页面显示"继承自 …"，可点开看每层的值。

### 2.2 `settings` 里每个键是什么（2026-11-24 线上 183 行里共出现 31 个键，下表全部覆盖；`appendix/field_rule_keys.md` 是出现次数统计）

| 键 | 含义 |
|---|---|
| `enabled` | 这个范围是否生成该字段（Item Highlight 只在 Amazon 开；attributes 只在 Wholesale 开） |
| `mode` | `plan` = **两次调用**（该字段自己的 Call 1 规划 + Call 2 写作）；`direct` = **一次调用**直接写 |
| `plan_system_prompt` / `plan_user_template` | Call 1 的指令 / 用户消息模板 |
| `plan_facts`、`plan_attributes` | Call 1 读哪些**事实**（`v_product_for_ai` 的列 + `marketplace_collection_name` + `set_pieces`）和**属性**（`filter_*` 等） |
| `plan_required_any_of` | Call 1 的"至少有一个"门槛：这些事实/属性全空则该字段报错 `required facts for Call 1 are empty` |
| `plan_model`、`plan_max_completion_tokens` | Call 1 用的模型（默认 `gpt-6.1-terra`）、token 上限（不设 = 10000；现有规则都没设） |
| `plan_output_schema` | Call 1 的严格 JSON schema（计划长什么样） |
| `plan_image_attempts` | Call 1 看图：0 不看、1 先带图失败后无图重试（"first try only"）、2 必须带图（"every time"，没图就报错） |
| `system_prompt` / `user_template` | Call 2（`direct` 时唯一的调用）的指令 / 消息模板；`{content_plan}` 占位符把 Call 1 的计划贴进来 |
| `facts` / `attributes` / `required_any_of` / `model` / `max_completion_tokens` / `image_attempts` | `direct` 模式下的对应项（`model` 默认 `gpt-6-luna`，`max_completion_tokens` 不设 = 10000） |
| `output` | `string`（默认）/ `list`（配合 `items` 条数）/ `object`（配合 `output_schema`） |
| `items` | 列表字段的条数（卖点 5 条） |
| `validation` | 长度等目标（`min_words/max_words/min_chars/...`）——**只是给模型的目标**，`WORD_VALIDATION` 已弃用 |
| `assembly`、`lookups` | 描述的 **HTML 模板**（`{{path}}`、`{{#each}}`、`{{#if}}`、过滤器）和查表；HTML 由代码拼装，不让模型写 HTML |
| `taxonomy_preference` | 是否附上类目偏好 JSON（默认附） |
| `use_shared_rules` | `false` = 不加品牌语气和 '*' 里的共用文字（选择规则仍保留） |
| `plan_keys` | 把 Call 1 计划的哪几个键传给 Call 2（默认全部） |
| `plan_record` | 该字段不产出文案、只产出结构化记录（Wholesale `attributes`：status/review_flags/属性），合并到 `last_selection_parsed` 顶层，导出和颜色变体会读它 |
| `label` | 给模型看的字段名（"Plan only the {label}"） |
| '*' 行专用（`STAR_ONLY`） | `use_field_prompts`（**总开关**）、`system_prompt`/`plan_system_prompt`（"这一格共用"文字，如套装写法）、`brand_voice`（语气代码或 `false`）、`selection_rules`、`rules_from`（借用另一个平台的规则，基准测试用） |

### 2.3 一次调用是怎么拼的（`runField`）
```
Call 1 的 system = 选择规则(平台通用+平台) + '*'.plan_system_prompt(共用) + 字段.plan_system_prompt + "Plan only the {label}…"
Call 1 的 user   = plan_user_template(渲染 plan_facts/plan_attributes) + [照片标签] + [类目偏好 JSON] + [审核备注]
Call 2 的 system = 品牌语气 + '*'.system_prompt(共用) + 字段.system_prompt + "Write only the {label}…"
Call 2 的 user   = user_template(把 Call 1 的计划填进 {content_plan}) + [类目偏好 JSON] + [审核备注]
direct         = system 含 选择规则 + 品牌语气 + 共用 + 字段指令；user 直接渲染 facts
```
- 三个字段**并行**跑；一个字段内部 Call 1 → Call 2 顺序执行。**任何一个字段失败，整个条目标记 `failed`**（全有或全无），并记录失败原因。
- 事实渲染：数组 → 逐行 `- x`；**对象（套装的按组件 JSON、set_pieces）→ JSON**。
- 审核页"重新生成"把审核者的备注作为 `## REVIEWER NOTES` 追加到每次调用的输入末尾。

### 2.4 三个"共用模块"（页面顶部 Shared modules）
| 模块 | 表 | 作用 |
|---|---|---|
| **Selection rules**（选择规则） | `marketplace_selection_rules` | 告诉模型"从产品资料里优先挑什么"。**General（空码）+ 平台文字两段都用，General 在前**；放进每个读事实的调用最前面。 |
| **Brand voice**（品牌语气） | `marketplace_brand_voice` | 每个平台的买家、目标、平台看重什么（rewards）、强调、语气（sound）、规则、写作风格；平台留空的项沿用 "Homelegance general"（空码行）。字数/条数这类格式规则**不放这里**。 |
| **Category preferences**（类目偏好） | `taxonomy_preferences` + `compliance_rules` | 见 03；按类目写优先卖点、关键词、类目写作重点；下层叠加在上层后面。 |

## 3. 草稿 → 测试 → 发布 → 回滚

- 页面编辑的是 **`fp_draft` 草稿**；`listing-api` 只读线上表。**保存**（`field_prompts_save`，一个事务）只改草稿，不影响正在跑的批次。
- **范围化发布**（`sql/145`）：发布/回滚/丢弃/历史都按**范围**——某个平台代码，或 `shared`（Global 规则、通用选择规则/品牌语气、全部类目偏好）。每个范围有自己的版本号（`field_prompt_scope_versions`，快照整份 `doc`）；生成结果的 `last_model_config.version` 记录当时用的各范围版本。
- **测试**（右侧 "What the model receives" → *Test*）：填型号，选 **Draft**（含未保存的改动，临时用、**不落库**）或 **Published**，点 Test → `listing-api.field_test` → `field_test_context_run`（把改动存进草稿后立刻抛 `FP999` 异常回滚，从而什么都不留）→ 真的调用模型，列出每个字段的结果、规划结果、发给模型的指令。测试只用该型号**自己的**照片。
- **回滚**：选范围 → 选该范围的一个版本 → 线上规则和草稿都换成那一版；回滚本身也记成新版本。
- **切换开关**（`use_field_prompts`）也先进草稿、发布后才生效；对生产平台开/关会在保存时二次确认。

**重要纪律**：直接改 `public.field_prompt_rules`（SQL）会**绕过草稿和版本**；若修改了公共解析函数（`field_rules_resolve`、`brand_voice_text`、`selection_rules_text`、`taxonomy_preference_json`、`field_test_context`），要运行 `select fp_draft_sync_functions()` 把改动同步到草稿 schema 的副本（`sql/175` 手工同步过 `fp_draft.field_test_context`）。

## 4. 套装（Set）怎么处理（2026-11-24 的结论）

用户的目标：**Field Prompt Manager 里不需要单独给套装设一套**——单品和套装共用同一套规则，同一份"给 AI 的事实"。做法：
1. **事实侧**：套装主型号（ERP `Single (2)=False`）会多读到 `set_pieces`（每个组件的型号/类型/数量/属性）；当它的 `Bullet Point 2` 为空时，每个空事实（描述/长描述/尺寸/重量/特点/面料/产地…）变成 `{组件型号: 值}` 的 JSON（缺值是空字符串）。现算、不入库（`ai_facts_fill`，见 06）。
2. **规则侧**：套装写法合并进通用规则：在 '*' 行（全局和类目级）的 `plan_system_prompt`/`system_prompt` 里加一段 **"# WHEN THE PRODUCT IS A SET (set_pieces is supplied)"**，只在有 `set_pieces` 时生效。合并时 134 条套装专用规则被删，**保留 52 条**，因为这些确实**按套装类型不同**：HD/OVSTK/WFAIR 的 `product_name`（标题的结构化 schema / 模式不同）、Overstock 的 `*`、`feature_bullets`、`product_description`（餐桌套装 vs 其他套装的写法不同）、Wholesale 的 `attributes`（每个套装类型的属性不同）等。
3. 页面 Overview（`07c`）里仍能看到有套装行的格子：这是"确实有差异"的地方，不是遗漏。

## 5. 使用流程（操作手册）

1. 打开页面，左侧选 **平台**（Global=所有平台的底稿；右侧小标签 `on`/`旧流程` 表示该平台是否已开字段 prompt——现在六个都是 `on`）。
2. 选 **类目 / 品类**（左下树，数字=该层改过几项）。路径条显示 `Wayfair › Seating › Default`。
3. 选 **字段**：`Shared in this cell`（共用）、Title、Description、Bullets…；绿点=该范围会生成；不生成的收在 "Unused +N"。
4. 改设置：每项旁有来源和"在这一层改 / 恢复继承"。右侧 *View* 实时显示模型会收到的完整指令（颜色标出每段来自哪一层）。
5. 点 **Save**（进草稿）→ 右侧切 **Test**，输入型号（例如 `9050TPE-1SL`），选 Draft，点 Test，看每个字段的结果。
6. 满意后点 **Publish**，勾选要发布的范围（平台或 shared），可写备注；出问题点 **Rollback** 选范围和版本。
7. 总览：字段栏最右的 **Overview** 按"类目 × 字段"列出该平台改过的格子（点格子直接跳去编辑）。

![字段视图](images/07-fpm-field-view.jpg)
![测试模式](images/07b-fpm-test-mode.jpg)
![总览](images/07c-fpm-overview.jpg)
![这一格共用（含套装写法）](images/07d-fpm-shared-cell.jpg)
![选择规则](images/07e-fpm-selection-rules.jpg)
![品牌语气](images/07f-fpm-brand-voice.jpg)
![类目偏好](images/07g-fpm-category-preferences.jpg)

## 6. 特别点 / 用户的硬要求

- **每个字段完全独立**（用户 2026-11-19）：每个 平台×类目×字段 单独选 1 次或 2 次调用；**没有跨字段共用的计划**（用户明确拒绝"共享计划"选项）。
- 提示词由**模块**拼成（选择规则 / 品牌语气 / 套装共用文字 / 字段指令 / 类目偏好 JSON）；旧 Call 1 的 ROLE/GLOBAL SELECTION → 选择规则；旧 REFERENCE（优化偏好）丢弃；旧 Call 2 ROLE 完全删除（"不要了"）；Wholesale 的 CATEGORY CONTENT PRIORITIES → 类目偏好 `guidance`（对所有平台生效）；GENERAL WRITING STYLE → 品牌语气 `writing_style`。
- 描述的 **HTML 由代码拼装**（`assembly`），不让模型写 HTML。
- **只有六个平台**，没有测试平台；`Overstock-test1030` 仍在 `field_prompt_rules`（5 行）作为最后一个测试范围，可清。
- 标题里的 `【collection name placeholder】`、collection 名末尾下划线（`Maverick_`）是**故意的**，不要当 bug。
- 长度/字数只是目标，用户说"不要太在意长度"，基准测试里也不比较长度。
- 2026-11-19 基准（`prototypes/field-prompt-benchmark.html`）：6 平台 × 6 SKU，新路径与旧路径持平，Wayfair 略差（标题偶有怪插入）；之后用户说"全部开启 new flow"，六个平台全部 `use_field_prompts=true`。
- 旧的"门槛 prompt"（生成时要求有一条手写的整套 prompt 才放行）和旧的整套 prompt 编辑/同步体系**已全部删除**（`sql/177`、`178`）；仓库里再看到相关字样一律是遗留，忽略（见 13 §C）。

## 7. 通用适配点（重构 / 换领域）

| 可复用件 | 说明 |
|---|---|
| **"范围 × 字段 → settings(JSON)" 单表 + 逐键继承解析函数** | 与领域无关：任何"多层默认 + 局部覆盖"的配置系统（定价、文案、校验规则）都可以套；解析函数 30 行 |
| 草稿 schema + 发布快照 + 按范围版本 | 通用的配置治理：草稿隔离、快照式发布、回滚也是新版本 |
| "测试 = 保存草稿后抛异常回滚" | 不用复制环境也能无副作用试跑 |
| plan/direct 两种模式 + 每个字段独立 | 对任何"多输出字段的 LLM 生成"通用；plan_record 把结构化记录和文案分开 |
| 事实白名单（`facts`/`plan_facts`）+ `required_any_of` 门槛 | AI 只看白名单里的列，空了就明确报错而不是编造 |
| 模块化提示词（选择规则/语气/共用/字段/偏好） | 把"稳定的品牌口径"和"随字段变化的指令"分层，改一处全局生效 |
| 平台硬规则键不被类目覆盖（`field_rule_platform_keys`） | 约束类配置和内容类配置用不同的优先级，是个值得保留的设计 |

## 8. 验证与已知问题

- 验证：`field_test`（草稿/已发布）逐个型号；Wayfair/Amazon/HD/Overstock/Walmart/Wholesale 六平台在合并套装规则后各跑了 4 个型号（3 个套装+1 个单品）全部通过；合并前后用 `field_prompts_doc` 对比草稿与线上。
- **并发上限**：同时从浏览器发太多测试调用会触发 Edge Function 的 `WORKER_RESOURCE_LIMIT`（算力），单独重跑可过；批量测试请每次 ≤3 个并发。
- 发布时若同一平台的批次正在跑，每一轮会重新读规则（同一批次里可能混用两个版本；结果里记录了版本号）。
- `Overstock-test1030`、`shared` 范围各 1–2 个版本；页面里"总览"是只读辅助。
- 重新跑 `scripts/split_prompt_rows_to_fields.py` 会**覆盖**页面里的手工修改——不要再跑。
