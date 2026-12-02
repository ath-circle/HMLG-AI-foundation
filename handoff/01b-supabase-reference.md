# 01b · Supabase 参考手册（项目配置 · Edge Functions · 数据库对象 · 权限 · 限制）

> 这份是"Supabase 各方面"的查表文档，**所有数字和开关都是 2026-11-24 对线上项目实测的**（Management API + SQL，只读）。架构叙事见 `01-system-architecture.md`，账号流程见 `11-accounts-access.md`，运维命令见 `12-operations-runbook.md`。
> 范围说明：`mapping-ai`（模板导出）和 `dropbox-export` 不在本次交接范围，下表只列名字，不展开。

## 1. 项目与配置速查

| 项 | 值 |
|---|---|
| 区域 / 状态 | `ap-northeast-2`（首尔）/ ACTIVE_HEALTHY |
| Postgres | 17.6；库大小 269 MB。最大的表：`product_info_master` 75 MB、`erp_catalog_raw` 38 MB、`batch_items` 33 MB、`product_attributes` 17 MB、`marketplace_fields` 12 MB（另有两张 `_bak_*` 快照 12 MB + 8 MB） |
| 扩展 | `pg_cron` 1.6、`pg_trgm` 1.6、`pgcrypto`、`uuid-ossp`、`pg_stat_statements`、`supabase_vault`（**一个 secret 都没存**）、`plpgsql` |
| Schema | `public`（72 表 + 8 视图）、`fp_draft`（Field Prompt Manager 的草稿副本：4 张表，**不对外暴露**）、`auth`、`cron`、`extensions`、`storage`、`realtime`、`vault`、`graphql*`（空壳） |
| API 暴露 | PostgREST 只暴露 `public` 和 `graphql_public`；**`max_rows = 1000`**（单次查询最多 1000 行，大表必须分页/分块）；`extra_search_path = public, extensions` |
| 角色超时 | `anon` 3 秒、`authenticated` 8 秒、`authenticator` 8 秒（另有 `lock_timeout` 8 秒）；`service_role` 没有单独设置，但经 REST 调用同样会撞 8 秒（真发生过：`erp_apply_catalog` 一次 16–25 秒，只有 Management API 路径能跑完）。**所以任何超过几秒的数据库任务都要分块**，或用 Management API 直接执行 |
| 定时任务（pg_cron，UTC） | 2 个：`listing-requirements-purge-archived`（每天 03:30，`select listing_req_purge_archived()`，清掉归档超 30 天的需求单）、`dropbox-media-links-cleanup`（每周日 03:00，`select dml_cleanup()`，范围外） |
| Realtime | 没有任何 publication，**没有页面订阅实时数据**（Copy Table 也没用，见 07） |
| Storage | 只有一个**私有**桶 `content-templates`（Content Import 的模板文件，范围外）。**照片不在 Supabase Storage，在 Cloudflare R2**（见 04） |
| Vault | 空 |
| 本地 `supabase/config.toml` | 是 CLI 脚手架（`project_id = "Claude"`、本地端口），**不是线上配置**；仓库里没有 `supabase/migrations/`，也不使用 Supabase CLI 的迁移机制。本机的 `supabase.exe` 被应用程序控制策略拦着，**不要绕过**，一律用 Management API（`handoff/tools/sbsql.py`、`scripts/deploy_function.py`） |
| 机密怎么存 | Edge Function 的 Secrets（§6）。本地 `.env` 只有 `PROJECT_REF`、`ACCESS_TOKEN`（Management API 的个人令牌，**读配置/执行 SQL/部署函数够用，没有改 Auth 配置的权限**）以及各种 API key；`.env` 在 `.gitignore` 里，从未提交 |

## 2. Edge Functions（线上 8 个）

| 函数 | 线上版本 | `verify_jwt` | 作用 | 谁能调（函数自己校验） | 部署（额外要带的共享文件） |
|---|---|:--:|---|---|---|
| **listing-api** | v136 | **关** | 生成引擎 + Copy Table 的全部后端 + 一批遗留动作（§3） | 逐动作校验，见 §3；`process` 只认函数自己的内部调用 | `python scripts/deploy_function.py listing-api supabase/functions/_shared/marketplaces.ts`（要带上它 import 的共享文件，漏带会 400 `Module not found`） |
| **field-prompts** | v4 | 关 | Field Prompt Manager 的后端：动作 `load`、`versions`、`save`、`publish`、`rollback`、`discard` | 登录 + `app_users.active` + role ∈ {editor, admin}；`save/publish/rollback/discard` 只有 admin | 无共享文件 |
| **import-catalog** | v22 | 关 | ERP 导入：`kind` = `erp_ingest`（存 raw）、`erp_status`、`erp_diff`、`erp_apply_catalog`（25 型号/次）、`erp_apply_relations`（40 套装/次） | role ∈ {editor, admin}（`callerRole`）；另有可选的 `APP_PASSCODE` | 无 |
| **r2-upload** | v22 | 开 | 照片上传：动作 `check`、`done`、`list`、`start`、`batches`、`export`（签名 URL + HEAD 校验入库） | 登录 + `active`（任何角色） | 无 |
| **admin-users** | v10 | 开 | 账号管理：`list`、`create`、`update`、`delete`、`reset_password` | admin（`requireAdmin`） | 无 |
| import-content | v15 | 开 | Wholesale 的内容导入/导出（范围外，见 `extra-modules/08`） | editor/admin | 无 |
| mapping-ai | v16 | 关 | 模板导出的 AI 提议（**范围外**） | — | — |
| dropbox-export | v59 | 开 | Dropbox 照片导出（**范围外**） | — | `_shared/marketplaces.ts` |

要点：

- **`verify_jwt` 关 ≠ 没鉴权**：`listing-api`、`field-prompts`、`import-catalog` 关掉网关校验是因为它们自己用 `Authorization` 里的用户 JWT 调 `/auth/v1/user`，再查 `app_users`（role、active）。`deploy_function.py` 部署时**保持函数当前的 `verify_jwt` 设置**，不会改它。
- 函数里访问库用的是 service key（绕过 RLS）：先取 `SB_URL` / `SB_SERVICE_ROLE_KEY`，没有就用平台注入的 `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`。线上**没有设 `SB_*`**，用的是平台注入的那组。
- 删函数：Management API `DELETE /v1/projects/{ref}/functions/{slug}`；列函数：`GET /v1/projects/{ref}/functions`。
- 日志：Supabase Dashboard → Edge Functions → 对应函数 → Logs（agent 没有读日志的接口，要用户截图或在函数里把错误写进响应/表）。
- 函数里的算力上限：同时从浏览器发太多生成/测试请求会出 `WORKER_RESOURCE_LIMIT`；批量重活（解析 xlsx）放浏览器端做。

## 3. `listing-api` 动作总表（文件末尾的 `Deno.serve` 分发块，`index.ts` 约 3660 行起）

先过 `APP_PASSCODE`（线上为空 = 不校验），再逐动作校验角色：

| 动作 | 谁能调 | 作用 |
|---|---|---|
| `start` | 任何有效账号；平台是 `website-wholesale` 时要 editor/admin | 建批次并启动轮询链（见 06） |
| `process` | 只接受函数**自己的内部调用**：`Authorization` 必须等于 service key（常量时间比较，v134 起；浏览器、公开 key、外人都得 401） | 取一批条目处理（内部 worker，靠租约防重） |
| `resume_chain` | 任何有效账号 | 页面 stall-watch 发现批次停了就请求重启轮询链 |
| `status`、`cancel` | 任何有效账号 | 批次进度 / 取消 |
| `field_test` | 任何有效账号 | Field Prompt Manager 的 "Test"（草稿或已发布规则，不落库，见 05） |
| `list_batches` | 任何有效账号（Wholesale 要 editor/admin） | 批次下拉；"Resume a batch" |
| `batch_results` | 任何有效账号 | 页面里 "Download results" 的 CSV 数据（只读 Supabase） |
| `review_me`、`review_load`、`review_save_cell`、`review_status`、`review_history`、`review_note_add/resolve/delete`、`review_regen`、`review_trace` | 登录账号；批准/重新生成要 editor/admin；`review_trace` 只有 admin | Copy Table（见 07、11） |
| `item_detail`、`batch_payload_rows`、`batch_collections` | admin | Payload Viewer（看 system/user prompt 与请求/响应） |
| `collection_masters`、`resolve_collections`、`generate_collection_names`、`stage_collection_upload`、`confirm_collection_names` | 任何有效账号 | Marketplace Collection Names 标签（标题第一个词，见 06 §8） |
| `get/save_collection_prompt`、`get/save_collection_stage_prompt` | admin | collection 共享提示词（Call 0 与命名） |
| `extract_config_get`、`extract_lookup`、`extract_config_save` | 任何有效账号 | Extract Data 标签 |
| `save_reviewed` | 任何人（直接返回 410） | **已移除**：原来从 Airtable 读 Reviewed 行写进 `reviewed_listings`；v136 起只返回 410 和一句说明 |
| `create_bundle_masters`、`create_missing_sets` | editor/admin（`requireExportRole`） | **遗留**动作（旧 Upload Catalog 的"建套装"）；新流程不再用，可清理 |

## 4. 数据库对象速查

- **表**：72 张，分组与行数见 `01` §5 和 `appendix/tables.csv`；函数清单见 `appendix/sql-functions.txt`（194 个自有函数 + 31 个扩展函数）；迁移索引见 `appendix/sql-migrations-index.tsv`。
- **视图（8）**：`erp_catalog_wide`（raw 展开成 152 个真实列，只有 service_role）、`v_product_for_ai`（AI 看到的产品事实，**只能末尾追加列**）、`v_product_facts`（EAV 事实：value_text/number/boolean，不含 value_json）、`v_product_public`、`v_product_upc`、`v_generated_results`、`v_generated_results_latest`（生成结果，**不含** Copy Table 的人工修改）、`v_taxonomy_preferences_unmatched`（类目偏好里匹配不到任何产品分类的行，Field Prompt Manager 的体检用）。
- **触发器**：几乎都是 `BEFORE UPDATE` 维护 `updated_at`。例外 4 个：`trg_pv_guard`（`prompt_versions`）、`trg_ms_guard`（`mapping_sets`）、`trg_tv_guard`（`template_versions`）共用 `guard_active_config()`——**状态为 ACTIVE 的行只允许改 status/updated_at/retired_at，其余一律报错，要"复制成新版本"**；`trg_mcr_fill`（`marketplace_category_routes`）写入时补 `marketplace_id` 和 `created_by`。
- **权限辅助函数**：`current_role_is(text[])`、`current_user_active()`——`SECURITY DEFINER`、读 `app_users`，RLS 策略里用它们判断调用者（`anon`/`authenticated` 可执行，返回 false 就是没权限）。
- **没有** enum 类型、没有 publication、没有 Vault secret。

## 5. 权限模型：三道闸（2026-11-24 逐项核对）

```
 浏览器（publishable key + 用户 JWT）
   │  ① 网关 verify_jwt（4 个函数开、4 个关）
   ▼
 Edge Function ── ② 函数内：JWT → /auth/v1/user → app_users(role, active) → 按动作放行
   │  用 service key 访问库（绕过 RLS）
   ▼
 Postgres ── ③ RLS：浏览器直连（supabase-js / REST）时才起作用
```

**③ 数据库层的真实状态**（修正：此前文档写"任何登录账号都能读写"是错的，策略会查 `app_users`）：

| 类别 | 表 | 规则 |
|---|---|---|
| **没有任何 policy**（41 张，含所有新表） | `erp_*`、`field_prompt_*`、`review_*`、`r2_*`、`content_import_*`、`collection_*`、`reviewed_listings`、`product_upc_codes`、`generation_*`、`pim_taxonomy`、`app_settings`…… | 开了 RLS 且无策略 = 只有 `service_role`（Edge Function）能碰 |
| **有 policy，且查 `app_users`**（28 张早期表里除 anon 可读那部分） | `product_info_master`、`batches`、`batch_items`、`batch_field_values`、`batch_issues`、`prompt_versions`、`listing_requirements`、`marketplace_category_routes`、`mapping_rule_proposals`、`template_filled_examples`、`app_users` | 读 = `current_user_active()`；写 = editor/admin；删 = admin；`app_users` = admin 全权 + 本人只读。**`batches`/`batch_items`/`batch_field_values`/`batch_issues` 只剩读策略**（它们的 INSERT/UPDATE 策略在 `sql/179` 删掉了，只有 service_role 能写） |
| **`anon` 公开可读**（`using (true)`，只凭公开 key 就能读，不用登录） | `attribute_label_aliases`、`canonical_fields`、`mapping_review_notes`、`mapping_rules`、`mapping_sets`、`marketplace_categories`、`marketplace_fields`、`marketplaces`、`product_attributes`、`product_identifiers`、`product_marketplaces`、`product_relations`、`selection_rules`、`source_files`、`source_records`、`template_versions`、`value_mappings`（17 张） | 写仍然要 editor/admin（删 admin）。**唯一例外**：`mapping_review_notes`（模板映射备注，范围外）的增/改/删对**任何已登录的 Auth 账号**开放（`using (true)`，不查 `app_users`） |
| **没开 RLS** | 3 张 `_bak_*` 快照（`_bak_pim_before_erp_only`、`_bak_prompt_rows_20261124`、`_bak_prompt_docs_20261124`） | 但已对 `anon`/`authenticated` **revoke 全部权限**，API 够不着；建议补 RLS 或确认后直接删掉 |

- 一个有 Auth 会话但在 `app_users` 里没有行（或 `active=false`）的账号：除了上面 17 张公开可读的表，什么都读不到、写不了。
- **可执行的 RPC**：共 37 个。18 个 `SECURITY DEFINER`（`mapping_*`、`listing_req_*`）只给 `authenticated`，函数内检查调用者；19 个 `SECURITY INVOKER`（`resolve_prompt_version`、`photo_priority`、`wf_*` 查询等）`anon`/`authenticated` 都能执行，但**以调用者身份运行，受 RLS 约束**。5 个写入类 RPC（`wf2_write_result`、`wf2_generate_field_values`、`claim_batch_item`、`release_batch_item`、`submit_field_override`）在 `sql/179` 收回，**只剩 service_role**。
- **新约定**：新表/新函数一律 `enable row level security`（表）+ `revoke … from public, anon, authenticated; grant … to service_role`，只通过 Edge Function 访问。

## 6. Auth 配置与 Secrets

**Auth（`GET /v1/projects/{ref}/config/auth`，只读核对）**

| 项 | 值 | 备注 |
|---|---|---|
| 登录方式 | 邮箱 + 密码；匿名登录关闭 | |
| `disable_signup` | **false（公开注册开着；用户 2026-11-24 明确决定保留）** | 页面没有注册表单（首页 "Create account" 只是预填好的邮件），但任何人拿公开 key 调 `/auth/v1/signup` 都能建 Auth 账号（需邮箱确认，`mailer_autoconfirm=false`）。新账号没有 `app_users` 行 = 只有 17 张公开可读表的读权限，其余被 RLS 挡住；唯一能写的是 `mapping_review_notes`（§8）。这是用户的决定，**不要擅自关**；真要关：Dashboard → Authentication → Sign In / Providers → "Allow new users to sign up"（`admin-users` 用 Admin API 建号，不受影响；agent 的令牌改不了这项） |
| Site URL / Redirect URLs | `https://ai.homelegance.work`；允许列表含 `ai.homelegance.work/*` 和两个 `pages.dev` 通配 | 已配好（早先文档写"待用户手动改"已过时） |
| 会话 | `jwt_exp` 3600 秒；刷新令牌轮换开启；密码最短 6 位 | |
| 账号数 | `auth.users` 13 个，`app_users` 12 个；多出的 1 个是 `example.com` 的测试账号（2026-09-18 建，从没登录过，没有角色），可删 | |

**Secrets（Edge Function 环境变量，只列名字；2026-11-24 的值状态用摘要比对得出，没读明文）**

| 名字 | 谁用 | 说明 |
|---|---|---|
| `OPENAI_API_KEY` | listing-api、mapping-ai | 模型名不在这里：每个字段的模型写在字段规则里 |
| `APP_PASSCODE` | listing-api、import-catalog | **线上是空字符串 = 不校验** |
| `WORD_VALIDATION` | listing-api | **线上 = `0`（字数校验已关）**；代码默认是开，所以这个 secret 不能删 |
| `PHOTO_REQUIRED` | listing-api | **线上没设 → 默认 = 需要照片**（字段要求带图而没有照片就报错）；设成 `0` 才允许无图调用 |
| `R2_IMAGE_BASE` | listing-api | 线上没设，代码默认 `https://images.homelegance.work`（正式值在 `app_settings.r2_image_base`） |
| `R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`R2_BUCKET`、`R2_PUBLIC_BASE` | r2-upload | R2 凭据与桶 |
| `R2_IMAGE_RESIZE` | r2-upload | 线上 = `1`（生成缩图链接，依赖 Cloudflare Transformations） |
| `DROPBOX_*`（3 个） | dropbox-export | 范围外 |
| `SUPABASE_URL`、`SUPABASE_ANON_KEY`、`SUPABASE_SERVICE_ROLE_KEY`、`SUPABASE_DB_URL`、`SUPABASE_JWKS`、`SUPABASE_PUBLISHABLE_KEYS`、`SUPABASE_SECRET_KEYS` | 平台自动注入 | 项目 2026-09-15 切到新版 API key 体系（publishable/secret key）；代码里同时兼容 `SB_URL`/`SB_SERVICE_ROLE_KEY` 覆盖名，线上没设 |
| `MAPPING_MODEL`、`MAPPING_REASONING` | mapping-ai | 线上没设（范围外） |

> **绝不要把任何 secret 的值写进文档、日志、回复。** Management API 的 `GET /secrets` 返回的是摘要，不是明文；要核对一个开关值，用"摘要与已知值比对"，不要打印。

## 7. 限制与坑（Supabase / Edge Function 特有）

1. **8 秒**：REST/RPC 的语句超时（见 §1）。大批量写入分块（ERP 25 型号/次、套装关系 40/次，页面带一次重试）；一次性大迁移走 Management API（`database/query` 没有这个限制）。
2. **1000 行**：PostgREST `max_rows`。读大表用分页或 RPC 聚合。
3. **一次调用 = 一个事务**（Management API）：多条语句同时成败；`do $$ … raise exception … $$` 是"演练后回滚"的标准手法（返回异常信息即结果）。
4. **函数改法**：`create or replace function` 是常态；先 `pg_get_functiondef` 取线上定义再做断言式替换，避免覆盖线上热修改。**`v_product_for_ai` 只能末尾加列**；删列要 `drop view` 重建。
5. **函数部署**走 Management API multipart（`scripts/deploy_function.py`），不要用 CLI；多文件函数要把共享文件一起带上。
6. **Management API 必须带 User-Agent**（`curl/8` 可用），否则部分调用被拒。
7. **Auth 配置读写权限**：`ACCESS_TOKEN` 能 `GET /config/auth`，但 `PATCH` 会 403（没有 `project_admin_write`）。需要改 Auth 设置只能让用户在 Dashboard 里点。
8. **`fp_draft` 不对外暴露**：草稿只能通过 SQL 函数（`field_prompts_save` 等）和 Management API 访问；PostgREST 看不到它。

## 8. 权限 / 安全：已处理与仍然存在的缺口（2026-11-24）

**已处理（2026-11-24，用户同意后）**

1. **`diag` 动作已删除**（`listing-api` v134，连同 `handleDiag`）。它没有任何调用者校验，能返回 Airtable 令牌的前 7 位、长度、whoami 和可见 base 列表；用户确认不使用 Airtable，所以直接删。现在调用返回 400 `Unknown action: diag`。
2. **`process` 动作只接受函数自己的内部调用**（v134）：`Authorization` 必须等于 service key（`spawnRound` 本来就带着它），用常量时间比较；浏览器、公开 key、猜到 `batch_id` 的外人都得 401。上线前用一个临时测试函数验证过：内部调用的密钥原样到达，守卫放行（线上函数里的 `SUPABASE_SERVICE_ROLE_KEY` 现在是新式 `sb_secret_*` 密钥，不是已停用的旧 JWT）；测试函数已删除。
3. **reviewer 不能再直接改生成结果**（`sql/179`）：5 个写入类 RPC（`wf2_write_result`、`wf2_generate_field_values`、`claim_batch_item`、`release_batch_item`、`submit_field_override`）只剩 service_role；`batches`/`batch_items`/`batch_field_values`/`batch_issues` 只剩读策略。回滚事务里、以一个有效 reviewer 的身份演练的结果：改前能读 4314 行、UPDATE 命中 1 行、`wf2_write_result` 对 anon/authenticated 可执行；改后仍能读 4314 行、UPDATE 命中 0 行、只有 service_role 可执行。`web/` 全文检索和 SQL 函数体检索确认没有页面/函数用到这些路径。回滚办法写在 `sql/179` 的文件头。

**仍然存在（用户的决定或范围外）**

4. **公开注册开着——用户明确决定保留**（§6）。后果：新注册并确认邮箱的任何人，除了能读 17 张公开表，还能增/改/删 `mapping_review_notes`（Template Export 遗留的备注表，策略 `using (true)`，不查 `app_users`；影响很小）。要堵上只需一条迁移，把这张表的三条写策略改成要求有效账号——**没做，等用户说**。
5. **17 张表对 `anon` 公开可读**（§5）：含产品事实、映射数据和导入溯源。成本/供应商只在 `erp_catalog_raw`（仅 service_role），但"这些表里有没有不该公开的内容"没人复核过。
6. `listing_requirements`：任何有效账号能改任何人的需求单（用户接受的设计）。
7. 3 张 `_bak_*` 快照表没开 RLS（已 revoke API 权限，不可达）；1 个无角色的 `example.com` 测试 Auth 账号。
8. **Airtable 已整体清理**（`listing-api` v136、`sql/180`，2026-11-24）：代码、`AIRTABLE_API_KEY`/`AIRTABLE_BASE_ID` 两个 Secrets、两张镜像表（备份在 `_bak_generation_*`）都没了；`reviewed_listings.airtable_record_id` 这个列名保留（Copy Table 用 `rv:` 前缀写在里面）。
