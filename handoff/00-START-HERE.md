# 00 · START HERE：HMLG PIM 平台交接总览

> 目标：让一个全新的 agent（或新同事）在 30 分钟内理解系统核心：数据从哪来、怎么变成文案、谁在审核，以及哪些是用户的"硬要求"。快照日期 **2026-11-24**。
> **范围（用户限定）**：五个模块 —— ① ERP 导入 ② R2 照片上传 ③ Supabase 各方面 ④ Field Prompt Manager ⑤ Copy Table。
> **不包含**：Template Export、Prompt Assistant（均已确认不需要）、Dropbox Export。`extra-modules/` 里放着两份范围外的可选文档（Wholesale 内容导入导出、Listing Requirements），不看也不影响理解主线。
> 每份文档的结构一致：是什么 → 技术框架 → 业务逻辑 → 使用流程（带截图）→ 特别点/用户硬要求 → 重构可通用的适配点 → 验证与已知问题。

## 1. 一句话

HMLG（Homelegance / Fremont & Park 家具）的内部 PIM 平台：**ERP 导出文件是产品数据的唯一来源 → 存进 Supabase（Postgres）→ 按"平台 × 类目 × 品类 × 字段"的规则调用 OpenAI 生成 listing 文案 → 人在 Copy Table 里审核/修改/重新生成 → 导出 CSV。** 照片不在数据库里，在 Cloudflare R2；前端是静态页面（Cloudflare Pages），后端是 Supabase Postgres + Edge Functions（Deno）。

## 2. 全局链路

```
 ERP 导出 Excel ─► /erp-upload ─► import-catalog ─► erp_catalog_raw（原样 JSONB）
                    erp_field_map / erp_category_map / erp_value_map（翻译规则，数据驱动）
                                   ▼
        product_info_master（5697 个型号）+ product_relations（套装组件）+ UPC + 属性 + 分类
 照片文件夹 ─► /r2-upload ─► r2-upload ─► R2 桶 + r2_media_files（生成时当图片输入）
 Field Prompt Manager：草稿(fp_draft) ─发布─► field_prompt_rules + 选择规则/品牌语气/类目偏好/合规
 生成（Marketplace / Wholesale Copy Generation）：listing-api start → wf2_prepare_batch → 轮询 process
        每个条目：读 facts（v_product_for_ai + 套装 set_pieces）+ 照片 → 逐字段 Call 1 规划 + Call 2 写作
        → wf2_write_result → batch_items.ai_responses
 Copy Table（/review）：改格子 / 备注 / 单格重新生成 / 批准 → review_* 表（版本化，不覆盖 AI 原文）
```

## 3. 五个模块地图与阅读顺序

| 模块 | 文档 | 入口（页面 / 函数 / 关键表） | 截图 |
|---|---|---|---|
| ① ERP 导入 | `02-erp-catalog-ingest.md`、`03-taxonomy-categories.md`（分类归一，属于导入的一部分） | `/erp-upload/`；Edge Function `import-catalog`；`erp_catalog_raw`、`erp_*_map`、`erp_apply_catalog` | `images/02` |
| ② R2 照片上传 | `04-photos-r2.md` | `/r2-upload/`；Edge Function `r2-upload`；`r2_media_files` | `images/03*` |
| ③ Supabase 各方面 | **`01-system-architecture.md`（先读）**、**`01b-supabase-reference.md`（配置/函数/权限/限制，全部实测）**、`06-generation-engine.md`（生成引擎）、`11-accounts-access.md`（Auth/角色）、`12-operations-runbook.md`（SQL/部署/备份/排错）、`appendix/` | 全部表/函数/Edge Functions | `images/04*`、`images/10` |
| ④ Field Prompt Manager | `05-field-prompt-manager.md` | `/field-prompts/`；Edge Function `field-prompts`；`field_prompt_rules`、`fp_draft` | `images/07*` |
| ⑤ Copy Table | `07-copy-table-review.md` | `/review/`；`listing-api` 的 `review_*` 动作；`review_cell_versions` 等 | `images/06*` |
| 跨模块 | `13-decisions-and-open-items.md`（**接手第一天读**：用户拍板的决策、未完成事项、已删除的东西）、`14-reuse-and-refactor-guide.md`（复用与重构指南，重构时再读） | | |
| 范围外（可选） | `extra-modules/08-wholesale-and-content-import.md`、`extra-modules/09-listing-requirements.md` | | `images/05*`、`images/08` |

推荐顺序：00 → 01 → 01b → 13 → 02/03 → 04 → 05 → 06 → 07 → 11 → 12；要重构或搬到别的领域时再读 14。

## 4. 仓库地图（工作目录 `Supabase foundation/`）

```
web/                    前端（纯静态 HTML/JS，无构建；Cloudflare Pages 直接发布这个目录）
  index.html            首页（按业务分组的卡片，按角色显隐）
  erp-upload/ r2-upload/ field-prompts/ review/ listing-generator.html wholesale-generator.html admin.html ...
  export-template/      ⚠ 目录名是历史原因：里面的 shared.js / auth-storage.js / tour.js 是全站公共件，别删
supabase/functions/     8 个 Edge Function（listing-api 约 3400 行是核心）+ _shared/marketplaces.ts
sql/                    201 个编号迁移（NN_*.sql）；ALL_IN_ONE.sql 是汇总
scripts/                deploy_function.py、export_config_backup.py（"update backup"）、regenerate_all_in_one.py、测试
handoff/                本文件夹；tools/sbsql.py = 经 Management API 跑 SQL 的小工具（用法见 12）
airtable-backup/        配置备份（field-config.json、field-prompt-versions.json 会被 "update backup" 刷新）
docs/                   旧的 ARCHITECTURE.md / SCHEMA.md（大量仍有效，已删除功能的章节已标注）
Partial Raferance/      用户给的参考数据（ERP 样本等）
```

## 5. 环境与入口

| 项 | 值 |
|---|---|
| 线上地址 | `https://ai.homelegance.work`（Cloudflare Pages 项目 `hmlg-ai-listing`；`*.pages.dev` 同样可用） |
| 数据库/函数 | Supabase 项目（ref 在 `.env` 的 `PROJECT_REF`，区域首尔，Postgres 17） |
| 照片 | Cloudflare R2，公开域名 `https://images.homelegance.work` |
| 模型 | OpenAI；每个字段在规则里自己选模型（规划调用多为 `gpt-6.1-terra`，写作调用 `gpt-6-luna` 或 `gpt-6.1-terra`） |
| 机密 | 只在本地 `.env`（不入库）和 Supabase 函数 Secrets 里。**不要把任何值写进文档、日志或回复。** |
| Airtable | **已整体清理（2026-11-24，用户指令）**：listing-api v136 没有任何 Airtable 代码，`AIRTABLE_*` Secrets 已删，镜像表 `generation_*` 已删（备份在 `_bak_generation_*`，`sql/180`）。仓库里残留的 Airtable 字样一律是历史 |

## 6. 给接手 agent 的硬规则（踩过坑或用户明确要求的）

1. **ERP 是产品数据唯一来源**（照片除外，来自 R2）。不要往 `product_info_master` 写 ERP 以外的值；套装的空字段在**生成读取时**从组件现算，不存库。
2. **只有六个营业平台**：Wholesale（`website-wholesale`）、Wayfair（WFAIR）、Amazon（AMZLEX）、Home Depot（HD）、Overstock（OVSTK）、Walmart（WMDV）。`handleStart` 拒绝固定列表以外的名字；`marketplaces` 表里残留 13 个测试平台行，清理方式见 13。
3. **改文案规则只能通过 Field Prompt Manager**（或它背后的 `field_prompts_save` → `field_prompts_publish`）。直接改 `field_prompt_rules` 会绕过草稿和版本。
4. **含反斜杠的代码一律用 Write/Edit 工具，不要用 shell heredoc / `python -c`**：这个环境的 Bash 工具会把反斜杠减半，正则会悄悄坏掉（真发生过）。
5. **web/ 里可能有别的会话未提交的改动**：绝不 `git add -A web`；只提交自己的改动（"HEAD 文本 + 同一处编辑 → `git hash-object` → `git update-index --cacheinfo`"，不要用零上下文补丁）；部署用 `git worktree add --detach <dir> HEAD` 的干净副本，再 `wrangler pages deploy`。
6. **不要在生产里"为了测试"开新批次、删数据**，除非用户明确要求。测试用 Field Prompt Manager 的 "Test"（不落库）或回滚事务（`do $$ … raise exception … $$`）。
7. **数据库改动走编号迁移文件**（`sql/NNN_*.sql`），经 Management API 执行（REST 有 8 秒语句超时，大批量要分块）；改动同时更新文档并提交。
8. 用户说 **"update backup"** = 跑 `scripts/export_config_backup.py` + `scripts/regenerate_all_in_one.py` 并提交（**不要**备份 Airtable）。详见 12。
9. 不要当作问题上报：WORD_VALIDATION 已弃用（线上 secret = 0）；`【collection name placeholder】` 和 `Maverick_` 这类带下划线的 collection 名是故意的；ERP `Need Assembled` 与 bullet 文字矛盾的行以 ERP 为准、不要再提。
10. 用户的工作方式：直接给结论 + 要点，别写长篇；让他决策时只问真正需要他定的事；"清掉/做吧"类指令不用再确认；发现新问题先说是不是你这次改动引起的。
11. 权限/安全：`diag` 已删、`process` 只认内部调用、reviewer 对生成表的写权限已收回（2026-11-24，`sql/179`）；**公开注册按用户决定保留，不要擅自关**；**Airtable 已整体清理**（v136 + `sql/180`），不要再引入。以后发现新缺口：先报告并给建议，用户点头再改线上函数/配置；改 RLS/权限前先 `grep` 引用并在回滚事务里演练（`sql/179`、`sql/180` 的做法）。见 `01b` §8 和 13。

## 7. 术语

| 术语 | 含义 |
|---|---|
| Master / Single / Component | ERP 导出的行类型：Master（套装或款式主行）、Single（单品）、Component（套装下的组件行） |
| Set（套装） | 有 `COMPONENT` 关系的产品；判定依赖 ERP 的 `Single (2)`=False 且 `Bullet Point 2` 为空 |
| set_pieces | 生成时给 AI 的套装事实：每件的型号/类型/数量/属性；空事实按组件拆成 JSON，缺值为 `""`，不存库 |
| Call 0 / 1 / 2 | Wholesale 的 collection 阶段 / 字段的规划调用 / 写作调用 |
| 字段（field） | 生成的输出单位：`product_name`、`product_description`、`feature_bullets`、`item_highlight`（仅 Amazon）、`attributes`（仅 Wholesale） |
| scope（范围） | Field Prompt Manager 里规则生效的层级：平台 → 类目 → 品类 → 字段，具体优先 |
| follower（颜色变体） | 同批次里只差颜色的型号：第一个正常生成，其余用一次"改色"调用 |

## 8. 当前状态快照（2026-11-24，均实测；数字会随 ERP/照片上传变化，现值用 `appendix/snapshot.sql` 查）

- 产品 5697 个（= ERP 里的型号），套装 1981 个（组件关系 7383），UPC 12354 条；5697 个型号里 **2525 个在 ERP 里没有 Bullet Point**（数据缺口，只能让 ERP 补）；只有 393 个产品有价格。
- 生成：540 个批次、4314 个条目（GENERATED 2996、FAILED 1096、PENDING 221、NEEDS_REVIEW 1）；六个平台全部走字段规则；字段规则 183 行。
- 照片：R2 里 2139 个文件；只有 472 个产品有可用照片（约 8%），是对生成质量最大的限制之一。
- Supabase：72 张表、8 个视图、194 个自有函数、8 个 Edge Function、2 个定时任务；账号 12 个（1 admin、3 editor、8 reviewer）。
- 没做/待定、安全缺口、已删除的东西：全部在 `13`。

## 9. 截图索引

首页 `images/01-home.jpg` · ERP `02` · R2 `03`、`03b` · Marketplace Copy Generation `04`–`04e` · Copy Table `06`–`06d`（`06c` 是 admin 的"发给 API 的内容"）· Field Prompt Manager `07`–`07g` · 账号 `10` · 使用说明样例 `11`；范围外：Wholesale `05`–`05d`、Listing Requirements `08`。

![首页](images/01-home.jpg)
