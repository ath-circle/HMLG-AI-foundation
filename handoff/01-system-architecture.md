# 01 · 系统架构与数据模型

## 1. 技术栈与分层

| 层 | 技术 | 说明 |
|---|---|---|
| 前端 | 纯静态 HTML + 原生 JS（ES modules），无构建步骤 | `web/` 目录原样发布；页面各自内联脚本；**全站公共件放在 `web/export-template/`（目录名是历史原因，别删）**：`shared.js`（Supabase 客户端、i18n、主题、登录条）、`auth-storage.js`、`tour.js`（导览引擎）。表格用 Tabulator 6.3.0（cdnjs），xlsx 解析用 SheetJS/JSZip（浏览器端）。 |
| 托管 | Cloudflare Pages（项目 `hmlg-ai-listing`） | 域名 `ai.homelegance.work`（CNAME 到 `*.pages.dev`）。**直接上传部署**：`npx wrangler pages deploy web --project-name hmlg-ai-listing --branch main`。仓库有 GitHub remote（`ath-circle/HMLG-AI-foundation`），本地 `main` 领先 origin 几十个提交（数目见 `13`），**从未推送**——是否推送由用户决定。 |
| 数据库 | Supabase Postgres 17（含 pg_trgm、pg_cron 等扩展） | 72 张 public 表 + 8 个视图 + 194 个自有函数（`appendix/sql-functions.txt` 列了 225 个，多出的 31 个是扩展 pg_trgm 等装进 public 的函数）；另有 schema `fp_draft`（Field Prompt Manager 的草稿副本，4 张表 + 6 个函数，不对外暴露）。除 3 张 `_bak_*` 快照外全部开了 RLS，分两代：2026-09 之前的"地基"表（28 张：产品主档、批次、marketplaces、模板/映射、`listing_requirements` 等）有 RLS 策略，**策略会查 `app_users` 的角色**（17 张还对 `anon` 公开可读）；之后新建的表（41 张：ERP、字段规则、审核、R2、导入…）**没有任何策略 = 仅 `service_role`**，只通过 Edge Function 访问。完整、逐项核对过的权限表见 `01b-supabase-reference.md` §5。 |
| 后端 | Supabase Edge Functions（Deno/TypeScript）8 个 | 用 service key 访问库，自己校验调用者（见 §4；逐个函数的说明见 `01b` §2）。 |
| AI | OpenAI Chat Completions（`response_format: json_schema` 严格结构化输出） | 模型、token 上限、是否带图都在字段规则里按字段配置。 |
| 图片 | Cloudflare R2 + Cloudflare 图片缩放（`/cdn-cgi/image/...`） | 公开域名 `images.homelegance.work`；库里只存 key（`r2_media_files`）。 |
| 外部镜像 | 无 | Airtable 已于 2026-11-24 整体清理（代码、密钥、镜像表），不要再引入。 |
| 部署/运维 | `scripts/deploy_function.py`（经 Management API 部署函数）、Management API `database/query`（执行 SQL）、wrangler | 没有用 Supabase CLI 的 migrations 机制（`supabase/` 下无 migrations 目录）；也没有 CI。 |

## 2. 职责分层（用户 2026-09 拍板的原则，至今成立）

```
 webapp（配置 + 操作层）   上传/解析/审核/配置规则：页面只负责人机交互，不做业务判断
 Supabase（核心逻辑层）     确定性变换放 Postgres 函数；AI 内容由独立的生成链（listing-api）产出
```
关键设计线：**业务规则放在库里（函数 + 规则表），页面和任何客户端只负责展示和提交**——所以换前端、换导出客户端都不用重写业务逻辑。（原本还有第三层"VBA 执行层"，属于已搁置的模板导出功能，不在本次交接范围。）

## 3. 数据流（端到端）

```
ERP xlsx ─(浏览器解析)→ import-catalog.erp_ingest ─→ erp_catalog_raw / erp_catalog_changes
   └ erp_apply_catalog(25 型号/次) → erp_write_products → product_info_master（+ UPC、属性、变体分组、分类）
   └ erp_apply_relations(40 套装/次) → erp_write_relations → product_relations（COMPONENT）
照片文件夹 ─(浏览器)→ r2-upload（签名/校验）→ R2 + r2_media_files
Field Prompt Manager ─ field-prompts → field_prompts_save(fp_draft) → publish → field_prompt_rules(+scope_versions)
生成：listing-api.start → wf2_prepare_batch(batches, batch_items) → spawnRound → process 轮询
      wf2_next_items → wf2_field_context(规则+facts) → runField(plan/write) → OpenAI → wf2_write_result
审核：review_* RPC（review_cell_versions / notes / item_status）→ approve 写 reviewed_listings('rv:<id>')
导出：生成页和 Copy Table 里的 CSV 下载（`batch_results`，读 Supabase，含 Copy Table 的人工修改）
```

## 4. 认证与权限（细节见 `11-accounts-access.md`）

- 登录：Supabase Auth 邮箱+密码；会话默认存 `sessionStorage`，勾"记住我"才存 `localStorage`（`web/export-template/auth-storage.js`）。
- 浏览器只持有 **publishable key（公开的）+ 登录后的用户 JWT**。
- 每个 Edge Function 收到请求 → 用 `Authorization` 里的 JWT 调 `/auth/v1/user` 解析用户 → 查 `app_users`（`role`、`active`）→ 按动作要求的角色放行。**权限只在服务端判断，页面的显隐只是 UI。**
- 角色：`reviewer`（审核、看生成）、`editor`（reviewer + 上传/导入/批准/Wholesale）、`admin`（editor + Payload Viewer、账号管理、Field Prompt Manager 的编辑、"发给 API 的内容"）。
### 4.1 数据库权限的真实现状（摘要；完整表格见 `01b-supabase-reference.md` §5、§8）
- **新表（41 张）**：开了 RLS 且没有任何策略 = 只有 `service_role` 能碰，只经 Edge Function 访问。含 `erp_*`、`field_prompt_*`、`review_*`、`r2_*`、`content_import_*`、`collection_*`、`reviewed_listings`、`product_upc_codes`、`pim_taxonomy`、`app_settings`，以及含成本/供应商的 `erp_catalog_raw`。
- **早期"地基"表（28 张）**：有 RLS 策略，策略用 `current_user_active()` / `current_role_is([...])`（读 `app_users`）判断调用者：读 = 有效账号，写 = editor/admin，删 = admin（生成相关的 `batches`/`batch_items`/`batch_field_values`/`batch_issues` 四张表现在只剩读，写入只有 service_role，见 `sql/179`）。一个在 `app_users` 里没有行的 Auth 账号读不到、写不了这些表。
- **`anon` 公开可读（只凭公开 key）的 17 张**：`attribute_label_aliases`、`canonical_fields`、`mapping_rules`、`mapping_sets`、`mapping_review_notes`、`marketplace_categories`、`marketplace_fields`、`marketplaces`、`product_attributes`、`product_identifiers`、`product_marketplaces`、`product_relations`、`selection_rules`、`source_files`、`source_records`、`template_versions`、`value_mappings`。
- **已处理（2026-11-24）**：`diag` 动作已删除；`process` 只接受函数自己的内部调用；5 个写入类 RPC 和 `batches`/`batch_items` 等四张表的写策略已收回（`sql/179`），reviewer 不能再绕过 Copy Table 直接改 AI 原文。**仍存在**（详见 `01b` §8）：公开注册开着（用户决定保留），配合 `mapping_review_notes` 的 `using (true)` 写策略，新注册账号能写这张（范围外的）表；17 张表对 `anon` 公开可读；3 张 `_bak_*` 表没开 RLS（已 revoke API 权限，不可达）。
- 收紧办法（`sql/179` 就是这么做的）：先 `grep` 确认没有页面/函数在用这些表和 RPC，在回滚事务里演练，再提交迁移；不要直接 `revoke`。

## 5. 表分组（全表与行数见 `appendix/tables.csv`，2026-11-24 实测；数字会变，现值用 `appendix/snapshot.sql`）

| 组 | 表 | 作用 |
|---|---|---|
| 产品事实 | `product_info_master`（5697）、`product_attributes`（EAV，19022）、`product_identifiers`、`product_relations`（COMPONENT 7383）、`product_upc_codes`（12354）、`product_marketplaces`（空，变体角色） | 产品主档；AI 看到的产品事实只经 `v_product_for_ai` / `v_product_facts` |
| ERP 入口与分类 | `erp_catalog_raw`（11721，原样 JSONB）、`erp_catalog_changes`、`erp_field_map`（43）、`erp_value_map`（0）、`erp_category_map`（28）、`set_rollup_fields`（7，已全部停用）、`pim_taxonomy`（92）；视图 `erp_catalog_wide` | 见 02/03 |
| 字典与逐字段配置 | `canonical_fields`、`attribute_label_aliases`、`attribute_options`、`value_mappings`、`taxonomy_preferences`（99）、`compliance_rules`（4）、`marketplace_brand_voice`（7）、`marketplace_selection_rules`（7）、`listing_requirements`、`extract_data_config`、`content_templates`、`app_settings`、`prompt_ref_fact_fields`（27）、`prompt_ref_attribute_fields`（38） | 提示词的"原料"和参考列表 |
| 字段规则 | `field_prompt_rules`（183）、`field_prompt_scope_versions`（27）；schema `fp_draft`（草稿） | Field Prompt Manager 的数据，见 05 |
| 平台与类目 | `marketplaces`（23）、`marketplace_categories`（80）、`marketplace_category_routes`（89） | 平台清单与平台类目，见 03 |
| 模板导出相关（**不在交接范围，忽略即可**） | `marketplace_fields`（14731）、`template_versions`（65）、`template_filled_examples`（18515）、`mapping_sets`（66）、`mapping_rules`（299）、`mapping_rule_proposals`（11345）、`mapping_review_notes`、`selection_rules`（96） | 已搁置的"平台模板导出"功能留下的表；不要因为它们很大就去动 |
| 旧 prompt 版本（历史） | `prompt_versions`（1057）、`prompt_version_scopes`（1672） | 每个已生成条目用过哪个旧 prompt 的记录；`wf2` 的 SQL 仍读它们；现在**没有生效版本** |
| 生成运行 | `batches`、`batch_items`、`batch_field_values`、`batch_issues`、`batch_collections`、`collection_copy`、`collection_marketplace_names`（819）、`collection_name_prompt`、`collection_stage_prompt` | 见 06 / 08 |
| 审核 | `review_cell_versions`、`review_cell_notes`、`review_item_status`、`reviewed_listings` | 见 07 |
| 导入溯源 | `source_files`、`source_records`、`content_import_batches`、`content_import_changes` | 见 02 / 08 |
| 照片 | `r2_media_files`、`r2_upload_batches`、`dropbox_media_links` | 见 04 |
| 用户 | `app_users`（12） | 见 11 |
| 回滚快照（临时） | `_bak_erp_20261123_*`（4）、`_bak_pim_before_erp_only`、`_bak_prompt_rows_20261124`、`_bak_prompt_docs_20261124` | 清理前的备份，确认无误后可删 |

## 6. 函数家族（`appendix/sql-functions.txt` 有全清单）

| 前缀 | 数量 | 用途 |
|---|---|---|
| `wf2_*` | 31 | 生成管线：`prepare_batch`、`next_items`、`field_context`、`write_result`、`link_color_followers`、租约（lease）、collection 阶段、`item_detail` |
| `erp_*` | 15 | ERP 入口：`ingest`、`diff`、`apply_catalog`、`apply_relations`、`write_products/relations`、`taxonomy_resolve`、`orphans/purge`、`clear_non_erp` |
| `ci_*` | 16 | Wholesale 的 Content Import/Export（范围外，见 `extra-modules/08`） |
| `field_*` / `fp_*` | 17 | 字段规则：`field_rules_resolve`、`field_prompts_save/publish/rollback/discard/doc`、`field_test_context*` |
| `mapping_*` / `_mapping_*` | 25 | 模板映射（已搁置的模板导出功能，范围外） |
| `review_*` | 9 | Copy Table 的读写 |
| `prompt_*` | 10 | 旧 prompt 的发布/回滚（保留给历史和 `wf2` 内部） |
| `wf0_*` | 5 | 套装主型号创建/关联（`wf0_create_bundle_master`、`wf0_link_empty_set_masters` 等） |
| 其他 | | `r2_*`（照片 key/URL）、`ai_facts_fill`（套装事实）、`item_uses_field_prompts`、`set_rollup_apply`（停用）、`collection_*` |

## 7. 通用约定（改代码前要知道）

1. **新函数/新表一律 `revoke ... from public, anon, authenticated; grant ... to service_role`**（`enable row level security` + 只给 service_role）；这是 2026-09 之后的约定。老的"地基"表/函数不是这样（见 §4.1）。
2. **PostgREST 有 8 秒语句超时**（通过 REST 调 RPC）。长任务必须分块（ERP apply 25 型号/次、套装关系 40/次，页面带一次重试）；一次性大迁移走 Management API（无此限制）。
3. **函数的 `CREATE OR REPLACE` 是常态**：要改函数，先 `pg_get_functiondef` 取线上定义，在其上做断言式替换（`assert s.count(old)==1`），再写成新编号的迁移文件。这样不会漏掉线上热修改过的版本。
4. **视图 `v_product_for_ai` 只能末尾追加列**（`CREATE OR REPLACE VIEW` 的限制）；删列要 `drop view` 重建。
5. **成本/供应商/工厂字段只在 `erp_catalog_raw`**，只有 service_role 能读；AI 只看 `v_product_for_ai`（物理隔离，见 `sql/00_README.md` 闭环 #12）。
6. **i18n**：页面文案走 `data-i18n` + `addStrings({zh, en})`；每个页面都有 `?lang`/切换按钮；说明文档（guide.html）用 `data-zh` 属性做双语。
7. **导览（tour）**：引擎在 `web/export-template/tour.js`，每个页面自己的 `tour.js` 提供步骤；改步骤要同步 `?v=N` 缓存版本号。
8. **日期/ID**：批次号 `<前缀>-<yyyymmddhhmmss>-<4 位随机>`，前缀由 `_shared/marketplaces.ts`（`WF/AM/HD/OV/WM/WS/WE/EX`）决定。

## 8. 外部依赖清单

| 服务 | 用途 | 失效时的表现 |
|---|---|---|
| Supabase | 数据库、Auth、函数 | 全站不可用 |
| OpenAI | 文案生成（每字段 Call 1/2）、Call 0 与 collection 命名 | 条目失败（`FAILED`），可重试/继续 |
| Cloudflare Pages / R2 | 静态页面、照片 | 页面或照片不可用 |
| Dropbox | 另一个独立工具（本文不涉及） | — |
