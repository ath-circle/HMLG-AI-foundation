# 07 · Copy Table（原 Review Table，文案审核表）

> **一句话**：一行一个型号、一列一个字段的审核表。人可以改格子、打标记/写备注、让 AI **只重写某一个格子**、批准或退回整行，最后导出 CSV。**AI 的原文永远不被覆盖**，所有改动都是"新版本"。admin 还能展开任意格子看**发给 API 的完整内容**。
> 2026-11-24 起改名：Review Table → **Copy Table**（中文"文案表"），首页放在 Marketplace listings 组的第一个。

## 1. 位置

| 项 | 值 |
|---|---|
| 页面 | `https://ai.homelegance.work/review/`（`web/review/index.html`，Tabulator 6.3.0）+ `review/guide.html`（使用说明）+ `review/tour.js`（导览） |
| 后端 | `listing-api` 的 `review_*` 动作：`review_me`、`review_load`、`review_save_cell`、`review_status`、`review_history`、`review_note_add/resolve/delete`、`review_regen`、`review_trace`（admin）；另有 `list_batches`、`batch_results`（CSV）、`start`（New batch） |
| 表 | `review_cell_versions`（版本）、`review_cell_notes`（备注/标记）、`review_item_status`（批准/退回）、`reviewed_listings`（批准后写入的行，`airtable_record_id='rv:<batch_item_id>'`——列名是历史遗留，`rv:` 前缀表示来自 Copy Table） |
| 函数 | `review_rows`、`review_save_cell`、`review_set_status`、`review_copy`、`review_cell_history`、`review_item_info`、`review_note_*` |
| 迁移 | `sql/145_review_table`、`146`（状态/overlay）、`147`、`148`（`batches.created_by_name`）、`ci_export_generated` 等读 `review_copy` |
| 角色 | 登录即可**读、改格子、打备注**；**批准**和**重新生成**需要 editor/admin；reviewer 只能**退回**未批准的行；admin 另有"Sent to the API" |

![Copy Table](images/06-copy-table.jpg)

## 2. 数据模型

- **版本化**：改一个格子 = 往 `review_cell_versions` 插一行（`source` ∈ `ai`/`human`/`regen`）。**第一次修改前，AI 原文会作为第一行 `ai` 版本存下来**；格子当前显示的是最新一行；批次条目里的 `ai_responses.last_parsed` 永远是 AI 原文。
- **乐观并发**：保存时带 `base`（当前最新版本的 id）；不一致 → 抛 `CONFLICT: this cell was changed by someone else`，页面提示重载。`review_save_cell` 用 `pg_advisory_xact_lock(item/field)` 串行化。
- **状态**：`review_item_status` 一个条目一行（无行 = `pending`；`approved`；`returned`）。**批准**会写一条 `reviewed_listings`（`airtable_record_id='rv:<id>'`，下游导出读的就是这张表）；**退回/重置**则删掉它；**批准后再改任何格子 → 状态自动回到 pending 并删除该 reviewed_listings 行**（返回里 `reopened:true`）。
- **备注/标记**：`review_cell_notes`（`kind` = `comment`/`flag`，`resolved` 状态）。标记预设五个：待确认 / 事实不对 / 太长 / 太短 / 语气不对（`Needs checking / Facts wrong / Too long / Too short / Wrong tone`）。
- **导出**：`batch_results`（"Export CSV"）和 `ci_export_generated`（Wholesale 导出）都读 `review_copy()` 叠加层：**导出的是人修改后的文案**，CSV 多一列 Review Status；下拉"Approved only / 全部"决定哪些行进文件。

## 3. 界面与用法

顶栏：Marketplace 过滤 → Creator 过滤（`created_by_name`；旧批次是 `unknown`）→ 批次下拉 → **Reload** → **+ New batch**；搜索型号；计数条（Pending / Approved / Returned）；"Only rows with open notes"；"Approved only ▾ + Export CSV"。

1. **选批次**：Marketplace → Creator（可选）→ 批次下拉（批次号 · 平台 · 创建人 · 数量 · 日期）。
2. **读表**：列 = Photo（R2 缩略图；套装自己没有照片时显示占位）、Model（下面是类目）、Review 状态、Product Name、Product Description、Feature Bullets、(Item Highlight 仅 Amazon)……行高自适应；向右滚动看更多列。
3. **改格子**：**双击**格子直接编辑；或点开右侧面板的 "Edit the text" 文本框保存（Save）。
4. **选中格子**：单击/拖选多格，右侧出现 4 个悬浮按钮：**批准、退回、重新生成、备注**。顶部 "Return / Approve / Regenerate / Approve all pending" 对选中的行/格批量生效。
5. **右侧面板**（点开一个格子）：状态条 + Approve/Return；**Edit the text**；**Regenerate this cell**（可写"想怎么改"的备注，同时带上该格子所有未解决备注，重新生成后这些备注自动标为已解决）；**Notes**（标记按钮 + 评论输入）；**History**（所有版本，每个可 "Put this back"）；**Sent to the API**（admin，见 §4）。
6. **New batch**：Copy Table 里也能发起批次——选平台，把一列型号粘贴进第一个格子（或逐行输入，自动去重），点 Generate；新批次出现在顶部、自动轮询进度、卡住时自动 `resume_chain`。
7. **导出**：右上 "Approved only" 下拉选范围 → **Export CSV**。

![单元格面板](images/06b-copy-table-cell-panel.jpg)
![New batch](images/06d-copy-table-new-batch.jpg)

## 4. admin 功能：Sent to the API（2026-11-24）

在右侧面板最下面，**只有 admin 看到**。点开一个格子，自动调用 `listing-api` 的 `review_trace`（`me.role==='admin'` 才放行），从该条目的 `ai_responses` 读出并**按字段切分**（`### <字段>` 分节）：
- Call 1 system prompt / Call 1 user prompt（规划）
- Call 2 system prompt / Call 2 user prompt（写作）
- Models and call settings（whole record）：`last_model_config`（含规则版本）、`last_selection_model_config`、`last_validation`
- 顶部一行：该字段的写作模型、Call 1 模型、调用时间。
内容是**生成时存下来的**，不重新调用模型；旧批次或手工改过的格子可能没有记录（显示"Nothing was recorded"）。结果在页面里按格子缓存。
![Sent to the API](images/06c-copy-table-sent-to-api.jpg)

> 用途：核对"模型到底收到了什么"。例如 16829*3 的 Call 1 user prompt 里 `## PRODUCT DATA` 段是 `(not provided)`、下面才列特点——说明字段模板里某个事实槽没被填上（这是留着没动的一个线索）。

## 5. 重新生成（Regenerate）的实现

`review_regen`：取该条目 `field_test_context(平台, 型号)`（**已发布**规则 + 当前事实）→ `runField(item, ctx, field, settings, hint)`（hint = 输入框文字 + 该格子所有未解决备注）→ 套 `assembly`（描述的 HTML）→ `review_save_cell(source='regen')` → 备注标记为已解决。**同步执行**（页面等结果），批量最多 12 个格子、3 个并行。只用该型号自己的照片。

## 6. 特别点 / 用户要求

- 用户不使用 Airtable：Copy Table 取代了原来在 Airtable 里审核 Generation Items 的做法，要的是"覆盖式简单编辑 + 备注/标记 + 单格重新生成"。2026-11-20 用户亲自试过线上页面，确认显示/编辑/备注/重新生成都 OK。
- **AI 原文永不改**；所有人为改动可回退。
- **没做**：Realtime 自动刷新；颜色变体 follower 仍复制主型号的 **AI 原文**（不带人工修改）；旧数据迁移；`v_generated_results` 视图未叠加 review 层。
- Review 页的导览/说明里的"Review Table"字样已改成 Copy Table。
- 页面语言/主题偏好存在浏览器，与其他页面共用。

## 7. 通用适配点

| 可复用件 | 说明 |
|---|---|
| **"单元格版本表 + 最新版本即当前值 + 原文永远保留"** | 任何"AI 产出 → 人修改"的审核场景的最小数据模型（单表 `(item, field, value, source, note, created_by)`） |
| 乐观并发（`base` = 最新版本 id）+ advisory lock | 无需悲观锁的多人编辑冲突检测 |
| 状态 = "无行即默认状态" + 批准时物化导出行 | 状态表极小；导出系统只需读一张物化表 |
| 备注绑定到单元格 + 重新生成时自动喂回模型并解决 | 把"人的反馈"变成结构化输入，形成闭环 |
| 管理员 trace：存下每次调用的 system/user/model/version | 一个字段一个 trace 的审计模式；对任何 LLM 应用都值得做 |
| 表格组件用 Tabulator（单文件、CDN） | 可换成任意网格；业务只依赖 `review_rows` 返回的行结构 |

## 8. 已知问题

- 批次下拉里的批次状态不可靠（见 06 §3），用计数条看进度。
- 页面只在登录后可测；agent 要借用户已登录的浏览器窗格。
- 英文页标题现在是 "Copy Table · Copy Table"（`document.title` 拼了英文名+当前语言标题；中文是 "Copy Table · 文案表"），无害。
- 2026-11-24 线上数据：`review_cell_versions` 35 条（ai 9 / human 5 / regen 21）、`review_item_status` approved 2 / returned 4、备注 1 条——基本是用户的试用数据，不是生产使用量。批量重新生成的上限在页面里：`MAX_BULK = 12`、`BULK_PARALLEL = 3`。
