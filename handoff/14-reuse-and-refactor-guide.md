# 14 · 复用与重构指南

> 一句话：这套系统里**难复制的是业务判断**（用户的规则和决策，见 `13`），**容易搬走的是通用骨架**（本文第 2 节的 9 个模块）。重构或搬到别的领域时：骨架照搬、规则保留、实现随便换。
> 范围同交接文件夹：ERP 导入、R2 照片、Supabase（含生成引擎、账号）、Field Prompt Manager、Copy Table。各文档末尾的"通用适配点"一节是本文的原始素材。

## 1. 六个反复出现的设计模式

| # | 模式 | 一句话 | 位置 | 搬走时至少要有 |
|---|---|---|---|---|
| 1 | **原样 raw + 翻译表 + 声明式 apply** | 外部文件原样入库；"怎么翻译成内部表"写成数据，不写在代码里 | 02：`erp_catalog_raw`、`erp_field_map`、`erp_value_map`、`erp_apply_catalog` | 一张 JSONB raw 表 + 一张"外部列 → 内部列"表 + 一个按表驱动写入、带 `apply_hash` 的函数 |
| 2 | **规则即数据 + 变更预演** | 分类/映射规则放表里（阶段、优先级、条件列），改规则前先和旧结果对比 | 03：`erp_category_map`、`erp_taxonomy_diff()` | 规则表 + 一个"重算并对比"的函数；零差异再切换 |
| 3 | **范围 × 字段 → settings(JSON)，逐键继承；草稿 / 发布 / 版本分离** | 配置是一个 JSON，按"具体优先"逐键覆盖；草稿在独立 schema，发布是快照，回滚也是新版本 | 05：`field_prompt_rules`、`field_rules_resolve`、`fp_draft`、`field_prompt_scope_versions` | 一张规则表 + 一个 30 行的解析函数 + 一张版本快照表 |
| 4 | **无服务器长任务** | 立即返回 + 自调用轮询链 + 租约防重 + 页面 stall-watch 恢复；状态机放库里 | 06：`handleStart`/`guardedProcess`、`wf2_next_items`、`wf2_write_result`、`web/stall-watch.js` | 库里的"取一批 PENDING → 写回结果 → 租约"三件套；worker 无状态、可重入 |
| 5 | **读取时补空（派生值永不入库）+ 事实白名单** | 想给模型"完整信息"又不往库里写派生值：每次现算；AI 只看白名单视图 | 06：`v_product_for_ai`、`ai_facts_fill`、`set_pieces` | 一个白名单视图 + 一个补空函数；来源永远只有 ERP |
| 6 | **AI 产出 → 人审** | 单元格版本表（最新版本即当前值，AI 原文永远保留）+ 乐观并发 + 备注闭环 + admin trace | 07：`review_cell_versions`、`review_item_status`、`review_trace` | `(item, field, value, source, note, created_by)` 一张表 + `base` 版本号做冲突检测 |

## 2. 可抽取模块清单

| # | 模块 | 位置（真实路径） | 依赖 | 搬迁成本 | 搬走时要改什么 |
|---|---|---|---|---|---|
| M1 | ERP/外部数据入库 | 表 `erp_catalog_raw`、`erp_catalog_changes`、`erp_field_map`、`erp_value_map`；函数 `erp_ingest`、`erp_diff`、`erp_apply_catalog`、`erp_apply_relations`、`erp_write_products`、`erp_orphans`、`erp_purge_orphans`；页面 `web/erp-upload/index.html`；Edge Function `import-catalog` | 目标表 `product_info_master` 等 | 中 | `erp_field_map` 的行（ERP 列名）；目标表的列；套装判定（`Single (2)` 等）是 HMLG 的 ERP 约定 |
| M2 | 类目归一 | `erp_category_map`、`pim_taxonomy`、`erp_taxonomy_resolve/diff()`、`pim_taxonomy_sync()` | M1 | 低 | 类目名、"Set Packs"之类的规则行 |
| M3 | 照片上传 | Edge Function `r2-upload`（签名 URL → 浏览器直传 → HEAD 校验）、`r2_media_files`、`photo_priority()`、`product_image_urls()`、页面 `web/r2-upload/` | R2 凭据 | 低 | 文件夹语义（`wholesale/`、`walmart-upload`）、文件名打分正则 |
| M4 | 字段规则配置 | `field_prompt_rules`、`field_rules_resolve`、`field_rule_platform_keys`、`prompt_ref_fact_fields`、模块表（选择规则/品牌语气/类目偏好/合规） | 无（纯 SQL） | 低 | scope 维度（平台/类目/品类）换成你的维度；平台硬规则键清单 |
| M5 | 草稿/发布/测试 | schema `fp_draft`（4 表 + 6 函数）、`fp_draft_sync_functions()`、`field_prompts_save/publish/rollback/discard`、`field_test_context_run`、Edge Function `field-prompts`、`web/field-prompts/` | M4 | 中 | 改了主表函数就要重跑 `fp_draft_sync_functions()`，否则草稿副本里的函数是旧的（见 05） |
| M6 | 生成引擎 | `listing-api`（`handleStart`、`guardedProcess`、`runField`、`processFieldItem`）、`wf2_prepare_batch/next_items/field_context/write_result`、`web/stall-watch.js` | M4、M5、OpenAI | 高 | 字段集、Call 0/1/2 的结构、颜色变体判定都是家具业务 |
| M7 | 事实读取 | `v_product_for_ai`、`ai_facts_fill`、`item_uses_field_prompts` | M1 | 低 | 白名单列；套装补空逻辑 |
| M8 | 审核表 | `review_cell_versions`、`review_cell_notes`、`review_item_status`、`reviewed_listings`、`review_*` 函数、`listing-api` 的 `handleReview`、`web/review/`（Tabulator 6.3.0） | M6 | 中 | 网格组件可换，业务只依赖 `review_rows` 返回的行结构 |
| M9 | 账号与权限 | `app_users`、Edge Function `admin-users`、`callerRole`/`requireAnyRole`/`requireEditorUp`/`requireAdminRole`/`requireExportRole`（`listing-api` 约 300–380 行）、`current_role_is()`/`current_user_active()`、前端 `web/export-template/shared.js` + `auth-storage.js` | Supabase Auth | 低 | 角色清单；每个函数复制 20 行即可 |
| M10 | 运维工具 | `handoff/tools/sbsql.py`、`scripts/deploy_function.py`、`scripts/export_config_backup.py`、`scripts/regenerate_all_in_one.py` | `.env` 里的 `PROJECT_REF`/`ACCESS_TOKEN` | 低 | 没有——都是 Management API 薄封装 |
| M11 | 前端公共壳 | `web/export-template/shared.js`（Supabase 客户端、i18n、主题、登录条）、`tour.js`（导览引擎）、`web/switch.js`、`web/stall-watch.js`、`web/batch-results.js` | 无构建 | 低 | 两套 i18n 并存：多数页面 `data-i18n` + `addStrings({zh,en})`；Field Prompt Manager 用 `field-prompts/i18n.js` 的"短语词典逐文本节点翻译"——重构时统一成一种 |

## 3. 换领域（不是家具/不是文案）时，逐模块"专属 vs 通用"

| 模块 | HMLG/家具专属 | 通用（直接用） |
|---|---|---|
| ERP 导入 | 列名；`Single (2)`+`Bullet Point 2` 的套装判定；`Need Assembled`；Master/Single/Component 的行类型约定 | raw + map + apply 框架、`apply_hash`、分块 apply、浏览器解析、`erp_diff` 预览、孤儿清理 |
| 分类 | 类目/品类名（Bedroom/Beds…）、`Set Packs`/`Sectionals` 规则 | 两阶段解析（精确文本 → 带条件精修 → 兜底）、变更预演 |
| R2 照片 | `wholesale/` 与 `walmart-upload` 文件夹、文件名约定 | 签名 URL 直传 + 事后 HEAD 校验、路径即语义、发给 AI 前缩图 |
| FPM | 字段集（`product_name`/`product_description`/`feature_bullets`/`item_highlight`/`attributes`）、各平台字数条数 HTML 规则、品牌语气/合规内容 | 全部机制：继承解析、草稿/发布/回滚、Test 回滚、plan/direct、事实白名单、模块化提示词 |
| 生成引擎 | Call 0 的 collection 概念、颜色变体判定、套装 `set_pieces` | 轮询链 + 租约 + 取活/写回状态机、全有或全无的条目结果、存下每次调用的 system/user/model/version |
| Copy Table | 无 | 版本化单元格、乐观并发、备注闭环、admin trace |
| 账号 | 三个角色名 | `app_users(role, active)` + 函数内统一 `callerRole` |

## 4. 换数据源（ERP → API / PLM / 供应商表）

1. **保持 `erp_catalog_raw` 的形状**（每行一个型号，JSONB 一列）：API 同步 = 把 API 一页数据整理成同样的行，调同一个 `erp_ingest`；下游（map → apply）不用改。
2. 用 ERP 的 `Modify Time` 做增量；`apply_hash` 只含被读取的列，噪声列（库存、销售日期）不会触发写入。
3. **别忘了价格**：现在的导出多数不带 `Unit Price/Promotional Price/Level Price`，只有 393 个产品有价（2026-11-24）；换源时要确认新源有没有。
4. 型号一旦被 ERP 改名，按 `model_number` 字符串关联的表会对不上（`reviewed_listings`、`content_import_changes`、`mapping_rule_proposals`、`r2_media_files`、`dropbox_media_links`、`batch_items`）——要么保证型号稳定，要么加一张"改名映射"。
5. 切换后清历史数据：先 `erp_orphans()` 看，再 `erp_purge_orphans(dry_run=true)` 预演；有批次/审核历史的孤儿要保留（2026-11-23 当时就这样留下过 202 个）。
6. 保留"ERP 清空的格子 = 清空字段"的规则（`sql/171`，用户明确要求"一切以 ERP 为准"）；套装的组件信息永远在生成时现算，不要写回主表。

## 5. 重构：哪些是"设计"（保留），哪些是"实现"（可换）

| 层 | 当前实现 | 可替换为 | 替换时必须保留的契约 |
|---|---|---|---|
| 长任务 | Edge Function 自调用轮询链（`ROUND_BUDGET` 25 秒/轮、3 条/轮、并发 3、租约 180 秒、`MAX_CHAIN` 200、连错 5 次停） | 队列 + worker（pgmq / Cloud Tasks / Temporal） | 库里的 `wf2_next_items` / `wf2_write_result` / 租约语义；条目"全有或全无"；页面轮询状态 |
| `listing-api` 单体（约 4000 行） | 一个函数、一个 `switch` 分发 | 按领域拆：生成（`handleStart`/`handleResumeChain`/`guardedProcess`/`processFieldItem`/`runField`/`handleFieldTest`）、审核（`handleReview`）、collection（约 2850–3700 行一整块）、extract、遗留（`handleProcess` 后半、`handleProcessWebsite`、`save_reviewed`…） | 动作名与请求/响应形状（页面、Copy Table 都按它调用）；`callerRole` 系列放进 `_shared` |
| 前端 | 静态 HTML + 内联脚本，无构建 | 任意框架 | 对后端的调用契约；`review_rows` 的行结构；两套 i18n 统一 |
| 数据库 | Supabase Postgres + plpgsql + RLS + PostgREST | 任意 Postgres + 自己的 API 层 | 函数里的业务规则（解析、读取补空、状态机）原样可搬；RLS/Auth/PostgREST 需要用 API 层重做 |
| Airtable 镜像 | 已删除（v136 + `sql/180`） | — | 搬迁时不要再带回来 |
| 迁移机制 | 编号 SQL 文件 + Management API | Supabase CLI migrations / 任意迁移工具 | 编号文件里的断言式写法和头部说明 |

## 6. 推荐的重构顺序（风险从低到高，每步都带验证方式）

| 步 | 做什么 | 完成标准 / 验证 |
|---|---|---|
| 0 | **先补护栏**：跑一遍现有测试（见 `12` §7）、记下 `13`/`00` 里的快照数字、`update backup` 一次 | 测试全绿；备份提交 |
| 1 | **收权限**（`01b` §8）。`diag`、`process`、reviewer 对生成表的写权限已在 2026-11-24 处理（`sql/179` 的做法可当模板：`grep` 引用 → 回滚事务演练 → 迁移）；公开注册按用户决定保留。剩下的：`mapping_review_notes` 的 `using (true)` 写策略、17 张 `anon` 公开可读表的内容复核、3 张 `_bak_*` 补 RLS | 用无角色账号和 reviewer 账号直接打 REST/函数，确认被拒 |
| 2 | **清遗留**（`13` §B.8）：测试平台、`_bak_*`、旧 prompt 版本表与函数、旧代码路径 | 每项：先 `grep` 引用 → 迁移文件 → 部署 → 生成一个小批次回归 |
| 3 | **拆 `listing-api`**（按上表的缝） | 同一批输入前后输出逐字节一致（Field Prompt Manager 的 Test 可做对比） |
| 4 | **队列化长任务** | 取消/恢复/租约行为不变；故意杀掉 worker 后批次能被恢复 |
| 5 | **ERP API 同步**（本文 §4） | 同一份数据走文件和走 API，`erp_diff` 零差异 |

## 7. 别重来的做法（都是踩过的坑）

1. **把派生值写回主表**（套装的合并特点曾存库）→ 来源被污染，后来要整体清理（`sql/171–174`）。派生值永远现算。
2. **每个平台/品类维护一整套手写 prompt + 用它当"门槛"**（22 条 prompt 的时代）→ 改成按字段的规则表；没有 prompt 也能生成（`sql/177`）。
3. **让 Edge Function 解析大 xlsx** → `WORKER_RESOURCE_LIMIT`；大文件在浏览器端解析。
4. **长事务/大批量走 REST** → 8 秒超时；要么分块，要么走 Management API。
5. **在 shell 里写正则/含反斜杠的代码**（这个环境的 Bash 工具会把反斜杠减半）→ 用 Write/Edit 工具。
6. **多会话共用工作区时 `git add -A`** → 误提交别人的半成品；只提交自己的改动。
7. **为了测试在生产里开批次/删数据** → 用 Test（不落库）或回滚事务。
8. **删脚本前不查它被谁用**（删 `export_prompt_rows.py` 一度让 "update backup" 断了）→ 删之前 `git grep` 引用，并同步更新文档。
9. **入口没写清"谁能调用"的动作**（`diag`、`process` 曾经就是，`verify_jwt` 又关着）→ 每个动作入口都显式校验调用者；内部动作用函数自己的 service key 校验（`sql/179` 之前的 RPC 也一样：默认谁都能执行）。

## 8. 搬到新环境的最小清单

数据本身不在 git 里（产品数据靠 ERP 重新导入，照片留在 R2 桶里）；"结构和配置"按下面顺序复现：

1. 新建 Supabase 项目 → 按编号顺序执行 `sql/*.sql`（`ALL_IN_ONE.sql` **没有在空库上做过端到端验证**，原话见 `sql/00_README.md`；优先逐个文件跑，报错就照着修）。
2. 配 Edge Function Secrets（名字清单见 `01b` §6，**值只能凭记忆/密码管理器**）→ `python scripts/deploy_function.py <slug> [共享文件]` 逐个部署（`listing-api` 要带 3 个共享文件，见 `01b` §2）。
3. 恢复配置：`python scripts/export_config_backup.py --restore`（字段规则、品牌语气、ERP 翻译表等，按主键 upsert，不发布）；然后在 Field Prompt Manager 里确认并发布。
4. Cloudflare：新建 Pages 项目并 `wrangler pages deploy web`；R2 桶、公开域名、Transformations（`R2_IMAGE_RESIZE=1`）。
5. Auth：第一个 admin 必须直接在 Supabase 里建（Auth 用户 + `app_users` 行）——页面里不能授予 admin；之后在 `/admin.html` 建其他账号；Site URL / Redirect URLs 配成新域名；公开注册是否关闭由用户定（现状：开着，用户决定保留）。
6. 用 `/erp-upload/` 导入 ERP 全量导出（含价格列的那份）；照片用 `/r2-upload/` 补。
7. 验收：`00` §8 的快照数字（产品数、套装数、字段规则数）对得上；Field Prompt Manager 的 Test 跑几个型号；生成一个小批次 → Copy Table 里能看到。

> `scripts/disaster_recovery.py` 一次性重建 Supabase + Airtable + Cloudflare 的脚本，**涉及已删除功能和 Airtable 的部分已过时**，只当参考，别直接信。

## 9. 如果只能带走三样东西

1. **Field Prompt Manager 的规则模型**（05）：一张规则表 + 逐键继承的解析函数 + 草稿/发布/版本。这是最值钱、与领域无关的部分。
2. **ERP 的 raw + map + apply**（02）：原样存、翻译表、声明式写入、`apply_hash`、预演和孤儿清理。
3. **生成 worker 的状态机 + Copy Table 的版本模型**（06、07）：取活/写回/租约，以及"AI 原文永远保留、人改的是新版本"。
