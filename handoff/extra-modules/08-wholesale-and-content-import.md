# 08 · Wholesale Copy Generation 与 内容导入/导出（New Arrival / New Template）

> **一句话**：Wholesale（`website-wholesale`，给批发网站的 listing）是"internal 内容"链：粘贴型号 → **Call 0** 先给每个 collection 起名字+写 collection 文案 → 每个型号走字段模式（含**属性**：Style/Color/模板属性）→ 导出成 **New Arrival 表**（H–K+Style/Color）和 **New Template**（按类目的属性大表）。反过来，每月的 New Arrival / New Template 文件可以**导入**数据库。
> 这部分页面一直叫 Wholesale；2026-11-24 起中文/英文名是 **Wholesale 文案生成 / Wholesale Copy Generation**。

## 1. 位置

| 项 | 值 |
|---|---|
| 页面 | `/wholesale-generator`（`web/wholesale-generator.html` + `wholesale-generator/content-parse.js`、`content-import.js`、`content-export.js`、`payload-csv.js`、`guide.html`），首页 "Wholesale website → Wholesale Copy Generation"（editor/admin 才显示，服务端同样校验） |
| 标签页 | **Generate** → **Export Generated Content** → **Content Import** → **Payload Viewer**（admin） |
| 后端 | `listing-api`（生成、Call 0、导出生成内容的批次列表）、`import-content`（暂存/预览/应用/导出，editor+）|
| 表 | `content_import_batches`（16）、`content_import_changes`（2301）、`collection_copy`（129）、`batch_collections`（390）、`collection_stage_prompt`、`attribute_options`（517）、`content_templates`（3，保存的模板文件）、`canonical_fields`（含 `filter_*` 属性字段）、`product_attributes`、`product_info_master.selling_features` |
| SQL | `sql/94`（按平台过滤批次）、`95`（导入）、`96`（导出）、`105–111`（生成内容导出、Call 0、属性导出）、`123` 等；函数 `ci_*`（16 个）、`wf2_prepare/next/write_collection` |
| 批次前缀 | `WS-`（`_shared/marketplaces.ts` 的 `PERMANENT_CUSTOM_PREFIX`） |

## 2. Generate 标签（与 Marketplace 生成基本相同，平台固定为 website-wholesale）

![Wholesale Generate](../images/05-wholesale-generate.jpg)

流程：粘贴型号（每行一个）→ **Generate** → 后台链运行（同 06）。区别：
1. **Call 0（collection 阶段，`runCollectionStage`）**：在逐型号之前，按**目录里的 `collection_name`** 自动给这一批分组（**目录里名字为空的型号各自成一组**）。每组调用一次，让 AI 写 `collection_name`（目录有名字就用目录的，AI 只给空名字起名）和 `collection_copy`（50–130 词，不能有感叹号、AI 取的名字不能含 "Collection"、不能与已有 collection 重名，被拒的答案带原因反馈进下一次，每组最多 3 次）。**提示词是 `collection_stage_prompt` 单行共享**（admin 在 Payload Viewer 里改，**不在** Field Prompt Manager、不要 Sync Prompts——后者已删除）；模型固定 `gpt-6-luna`；每轮 `STAGE_NEXT_GROUP_MS=12s`，分批并发（`STAGE_CALLS_AT_ONCE=3`、每次 4 条文案）；**出错一律吞掉返回"已完成"，绝不阻塞逐型号阶段**。
2. 生成的 collection 文案**只为导出**，**不写** `collection_copy` 表（那张表只记"人工检查后导入的"）。
3. 逐型号：字段模式；Wholesale 的 `attributes` 字段是 `plan_record`（1 次调用），产出 `status`（`review_required` 等）/`review_flags`/属性（Style、Color、Bed Type…的枚举值，来自 `attribute_options`），结构化记录合并到 `last_selection_parsed` 顶层，导出和颜色变体都读它。
4. **`review_required`**：第 1 次调用判断"资料互相矛盾，不该生成"的型号，`workflow2_status` 仍是 `GENERATED`，但 `last_parsed` 里是 "Should not generate…" 的占位文字——**导出必须按 `last_selection_parsed->>status` 排除并在界面列出原因**（关键坑，`skipped`）。

## 3. Export Generated Content 标签

![Export Generated](../images/05b-wholesale-export-generated.jpg)

- 类型下拉：**"AI-generated copy (Wholesale 批次)"**（默认）→ 生成 `AI generated copy WS-….xlsx`：列 H=collection 名、I=collection 文案、J=`product_description`、K=`feature_bullets`（每行一条 "标题: 正文"，与库里 `selling_features` 同格式），其余列取产品库；**`review_required` 和失败的型号不进文件，单独列出原因**。该文件**可以直接回导**Content Import。
- 另一个类型 **"AI-picked attributes → New Template"**（`ci_export_generated_template`）：把 AI 选的 Style/Color/属性填进用户选的模板文件。
- 勾选 "Give every model of a collection the same Style"：同一 collection 的型号统一 Style（各型号选的 Style 投票，最多 3 个，`ci_collection_styles`）。
- 下方 "Recent batches" 列出最近的 WS- 批次及"有可用文案的条目数"（`generated_batches`），点批次可导出。
- 导出读 `review_copy()` 叠加层：**Copy Table 里人工修改并批准的内容就是导出内容**（见 07）。

## 4. Content Import 标签（导入每月的 New Arrival / New Template）

![Content Import](../images/05c-wholesale-content-import.jpg)

两类文件（都在**浏览器里解析**，函数只转发 JSON）：
- **NEW_ARRIVAL**（`new arrival` 表）：`H` Collection Name、`I` Collection Marketing Copy（只写在每个"组"——空行隔开——的第一行）、`J` Product Marketing Copy、`K` Selling Features & Benefits（单元格内换行分隔的 5 条 "标题 – 正文"）、`L–N` Style、`O–Q` Color。落点：`J → product_info_master.long_description`（与目录上传共用一列，**最后写入的赢**）；`K → product_info_master.selling_features`；`I → collection_copy`（一块一行，**不能只按 collection 名唯一**——同名在不同月/同月可有不同文案：Elowen、Liam、Orlo、Tyler）。套装行（`*2`、`*4`、`*5`）**只导属性不导文案**。
- **NEW_TEMPLATE**：`Casegood`（一张宽表分 7 个类目块：Bedroom/Youth、DINING、Occasional、Office、Accent、Media、Lighting）和 `Seating`（单独一张）+ `Values` 页（每个类目×属性的下拉选项）。落点：每个产品的网站筛选属性 → `product_attributes`（EAV，`canonical_fields` 里每个属性组一行 `filter_style`/`filter_color`/`filter_bed_type`…；多值属性同时写 `value_text`（逗号拼）和 `value_json`（有序数组，导出用））；`Values` → `attribute_options`（校验用，也是 AI 的枚举）。**Style/Color 只取 template，不取 New Arrival。**
- 流程：选文件 → **Read file**（解析）→ **暂存**为 `content_import_batches`（STAGED，附预览）→ 看预览 → **Apply**。**草稿文件可以预览，但只有标记为 Approved 才能 Apply**（文件名含 "approved" 默认为 Approved；2026-10 的 Carol 260922 是草稿，8、9 月是已批准）。`ci_apply` 把每个被改动的值记进 `content_import_changes`（含被覆盖的旧值），可回看/撤销。
- 事后验证（回滚演练）：导入 8、9 月 approved 文件后**逐格对比原 xlsx**，零差异（J 203、K 200、collection copy 25 块、模板 313 产品 3176 格）。

## 5. 导出到 Excel（`ci_export*`，`web/wholesale-generator/content-export.js`）

- **New Arrival**：新建一张 17 列表（H–K + Style/Color）。
- **New Template**：**填进用户选的模板文件**：只替换 Casegood/Seating **第 4 行起的数据行**，表头/合并单元格/下拉/Values 页**字节级原样**；用 JSZip 直接改 sheet XML，每个值放哪一列由模板自己的三行表头决定（合并单元格里非左上角的残留文字要忽略）。Seating 页的 "Other Features" 是**每个特性一列**（Swivel/Pull-out Bed/Tufting…+Arm Style/Back Style），按历史"值→列"对照放。
- 验收做法：导出再与原文件逐格比对（只差 `Jewelry  Box` 双空格→单空格、`Faux leather`→选项里的 `Faux Leather`；NBSP 原样写回）。

## 6. Payload Viewer（admin）

![Call 0 提示词](../images/05d-wholesale-call0-prompt.jpg)
- 顶部折叠区 **"Call 0 prompt — collection name and copy"**：System Prompt 和 User Template（必须含 `{products}`，可含 `{catalog_collection_name}`）两段可改，模型和输出格式固定，保存后用于下一批。
- 下面是 Payload Viewer（批次→条目→发给 OpenAI 的内容）和 CSV 下载（`payload-csv.js`）。

## 7. 特别点 / 用户的要求

- **所有 internal 内容（New Arrival/Template/website-wholesale）相关功能都放 Wholesale 页，不放 Marketplace 页**（2026-10-08 用户纠正过）。
- Wholesale 只对 editor/admin 开放（页面和函数都校验，reviewer 看不到入口）。
- Style/Color 要**固定枚举**：规则写进提示词，枚举由系统按类目从 `attribute_options` 注入；回测（8/9/10 月 313 个人工标注，留出 40%≈126 个，`gpt-6.1-sol`，纯文本无图）：Style 精确匹配 6%→30%（加 12 个历史范例）→70%（再加填写率统计），Color 51%→83%→85%，Bed Type 15%→56%→63%，Upholstery 96%、Type 98%、Seating Capacity 93%、Number Of Drawers 96%，Other Features 精度 92% 召回 71%。"永远填 Modern & Contemporary+Transitional"的基线 Style 精确 56%。**只有 4 个类目有人工答案**（Seating 158 / Bedroom-Youth 110 / Dining 37 / Office 8）；Accent/Lighting/Media/Occasional 没有范例，提示词保守、未验证。
- 属性提示词原本是"每类目一套 Prompt"（方案 A，`scripts/build_wholesale_attribute_prompts.py`），**现已并进 Field Prompt Manager 的 `attributes` 字段**（Wholesale 的 75 条规则里）。派生行不要手改——改底行重跑；每月导入新 Values/新模板后也要重跑（该脚本现在是**历史工具**，因为 Prompt Manager 已删除，改规则请直接在 Field Prompt Manager 里改）。
- 用户的 Call 0 约束：**目录里有名字就用目录的，AI 只给空名字起名**；生成的 collection 文案**只为导出**。
- 同批次的颜色变体 follower 对 Wholesale 同样适用，`attributes.color` 会重选。
- 还没做/没验证：用真实文件在线上点一次完整导入的验收（用户自己做）；Airtable `Attribute Fields` 参考表没有补 `filter_*`（Airtable 已不是配置来源，可忽略）；导入/导出页没进导览。

## 8. 通用适配点

| 可复用件 | 说明 |
|---|---|
| **暂存 → 预览 → 确认应用 → 变更日志（含旧值）** | 任何"人给的批量文件进库"的安全套路；STAGED/APPLIED/SUPERSEDED 状态 + 草稿/批准闸门 |
| **模板文件"只换数据行"导出**（JSZip 改 sheet XML） | 保持平台/内部模板的表头、合并、下拉、校验原样，不依赖服务端 xlsx 库（后者会丢这些） |
| 导入→导出**逐格往返比对**当验收标准 | 对任何导入/导出对称的功能都是最强的回归测试 |
| 分组 + 先写 collection 再写型号的"两阶段生成" | 先生成"共享上下文"（collection 名/文案），再逐个产品生成，可用于任何"组→成员"结构 |
| 枚举由系统按类目注入、AI 只在枚举里选 | 属性类输出的通用做法；`attribute_options` 既做校验也做提示 |
| "只导出被允许导出的"（`review_required` 排除+列原因） | 导出必须尊重生成阶段的"拒绝生成"信号 |

## 9. 已知问题

- `review_required` 的占位文字在 `last_parsed` 里（不是 NULL），任何新导出/统计都要先过滤。
- 迁移 `sql/145` 编号重复（Field Prompt 范围 vs Review Table），互不依赖。
- 用户上传的 Excel 里常见 NBSP 脏数据（`Eastern\xa0King`），Values 里也有，导入/导出都按原样保留。
