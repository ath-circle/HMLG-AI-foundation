# 12 · 运维手册（部署、SQL、备份、测试、排错）

> 目标：新 agent 拿到仓库后，**照着这一份就能安全地改库、改函数、发页面、恢复备份**。所有命令都在工作目录 `Supabase foundation/` 下执行（Windows；Git Bash 与 PowerShell 均可）。

## 1. 环境

| 项 | 说明 |
|---|---|
| 工具 | Python 3.12、Node 24、`npx wrangler`、git；**没有** Supabase CLI（`supabase.exe` 曾被本机应用程序控制策略拦截，**不要绕过**） |
| `.env`（本地，不入库） | 键名：`PROJECT_REF`、`ACCESS_TOKEN`（Management API，**无** `project_admin_write`）、`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`，以及导入脚本用的若干键。**绝不要把值打印/写进文档/回复。** |
| 函数密钥（Supabase 函数环境变量） | `OPENAI_API_KEY`、`R2_*`、`APP_PASSCODE`（目前空）、可选 `PHOTO_REQUIRED`/`WORD_VALIDATION`/`R2_IMAGE_BASE`/`R2_IMAGE_RESIZE`；`SB_URL`/`SB_SERVICE_ROLE_KEY` 由平台注入 |
| 共享助手 | `handoff/tools/sbsql.py`（Management API 跑 SQL，见 §2） |

## 2. 执行 SQL / 做数据库迁移

```powershell
python handoff/tools/sbsql.py "select count(*) from product_info_master"
python handoff/tools/sbsql.py --file sql/177_next_items_without_prompt.sql
```
- 走 **Management API**（`POST /v1/projects/{ref}/database/query`）：一次调用一个事务，**没有 PostgREST 的 8 秒限制**；必须带 `User-Agent` 头（助手已带）。
- **迁移文件约定**：`sql/NNN_snake_case.sql`（编号递增；现在到 `180`；个别编号重复且互不依赖）。文件头写成注释块：做了什么、为什么、哪些没动。**每次改库都新增一个迁移文件**，并在同一次提交里更新文档。之后可 `python scripts/regenerate_all_in_one.py` 刷新 `sql/ALL_IN_ONE.sql`（灾难恢复用的汇总，按编号顺序重放可重建库）。
- **改函数的标准做法**（防止漏掉线上热修过的版本）：用 `pg_get_functiondef(oid)` 取线上定义 → 在其上做**断言式替换**（`assert s.count(old)==1`）→ 把结果写成新迁移文件并执行。仓库里 `sql/168–177` 都是这么生成的（生成脚本在当时会话的 scratchpad，没入库；模式见本节）。
- **彩排**：先写 `do $$ begin … raise exception 'RESULT %', … ; end $$` ——异常信息会作为结果返回，同时整个事务回滚。用来验证"停用所有 prompt 版本后 `wf2_next_items` 仍返回条目"这类破坏性假设（2026-11-24 就是这么验证的）。
- **大批量写入**走 RPC 分块（ERP apply 25/40 个一块）；经 PostgREST 的调用有 **8 秒语句超时**。
- 新表/新函数：`enable row level security` + `revoke all … from public, anon, authenticated` + `grant … to service_role`。`create or replace view` 只能**末尾追加列**，删列要 `drop view` 再建。
- Supabase 表格里看原始数据：`erp_catalog_wide`（视图）比 `erp_catalog_raw`（JSONB）好读。

## 3. 部署 Edge Function

```powershell
python scripts/deploy_function.py listing-api supabase/functions/_shared/marketplaces.ts
python scripts/deploy_function.py field-prompts
python scripts/deploy_function.py import-catalog
```
- 第一个参数是函数名（目录 `supabase/functions/<名>/index.ts`），其后是**该函数 import 的共享文件**（仓库相对路径）。`listing-api` 需要 3 个共享文件，漏一个会得到 `400 Module not found`；`dropbox-export` 也用 `_shared`。其余函数是单文件。
- 脚本通过 Management API 的 `/functions/deploy` 多文件上传，**保持函数当前的 `verify_jwt`**（上面三个是 off，因为它们自己校验调用者；`admin-users`/`import-content`/`r2-upload` 是 on；新函数默认 off，逐个列表见 `01b` §2）。输出 `deployed: {'version': N …}`。
- **脚本部署的是工作区里的文件，不是 `HEAD`**：部署前先 `git status` / `git diff -- supabase/`，别把别的会话没写完的改动一起发上线（2026-11-24 就出现过：`listing-api/index.ts` 里有别人未提交的编辑）。
- **改了 `.ts` 不部署就等于没改**：这条在仓库里踩过两次（`listing-api` 曾落后源码很久）。部署后用页面或 `field_test` 验证。
- 删除函数：Management API `DELETE /v1/projects/{ref}/functions/{slug}`（2026-11-24 删掉两个不再使用的函数就是这样）。
- 想验证"网关会不会改写请求头"这类只能在线上看到的行为：临时部署一个一次性测试函数（`deploy_function.py zz-selftest`，新函数默认 `verify_jwt` 关）、调一次、**马上删掉**（含本地目录）。`process` 的内部调用守卫就是这样验证的：内部调用带的 service key 原样到达；另外注意线上函数里的 `SUPABASE_SERVICE_ROLE_KEY` 现在是新式 `sb_secret_*` 密钥，网关会拒绝已停用的旧 JWT 密钥（`Legacy API keys are disabled`）。
- 单个函数的算力/内存有限：同时并发太多浏览器测试会得到 `WORKER_RESOURCE_LIMIT`；**批量测试每次 ≤3 并发**。

## 4. 部署网页（Cloudflare Pages）

线上 = 你上传的那个目录。**不要直接从工作区部署**：`web/` 里常有别的会话未提交的改动（`git status` 里的 `web/*.html`、`_t.html` 等），会一起上线。固定做法：

```powershell
$wt = "$env:TEMP\hmlg_deploy"
git worktree add --detach $wt HEAD
# 把环境变量读进当前进程（不要打印）：CLOUDFLARE_API_TOKEN、CLOUDFLARE_ACCOUNT_ID 来自 .env
cd $wt
npx wrangler pages deploy web --project-name hmlg-ai-listing --branch main --commit-dirty=true
cd <回到仓库>; git worktree remove --force $wt
```
- 部署的是 **HEAD（已提交）** 的内容。所以"先提交再部署"；提交时只放自己的改动。
- **只提交自己的改动**的安全方法（工作区里别人的改动留在原处）：用 `git show HEAD:<file>` 取已提交文本 → 对它做**同一处编辑** → `git hash-object -w <tmpfile>` → `git update-index --cacheinfo 100644,<hash>,<path>` → `git commit`。**不要用 `git apply --cached --unidiff-zero`**（零上下文补丁会把相邻行换位置，首页曾因此坏掉）。
- 验证：`curl -sL https://ai.homelegance.work/<路径>?x=$(date +%s)`（**要 `-L`**：Pages 会把 `x.html` 308 重定向成 `x`）；或在已登录的浏览器窗格里打开页面看。偶尔有十几秒缓存延迟。
- 页面/脚本的缓存参数：`i18n.js?v=N`、`tour.js?v=N`、`hdr-icons.*?v=N`——改了文件要同步加版本号。
- 本地预览：`.claude/launch.json` 里有 `web-static`（`python -m http.server`），但页面要登录后才有数据；布局检查可以手动 `remove('hidden')` 看结构。**每改一个分组都逐张截图确认**（上次只检查了卡片名，漏掉了一张被拆开的卡片）。

## 5. Git 与提交

- 分支 `main`；本地领先 origin（`ath-circle/HMLG-AI-foundation`）若干提交，**从未推送**。是否推送由用户决定。
- 提交信息末尾加：`Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`（以当前会话提示为准）。
- 不要提交：`.env`、`handoff` 以外的生成物、别人的未提交改动。工作区里 `_t.html` 这类临时文件和 `reports/` 属于别的会话；`web/` 下已修改但未提交的页面也不是你的。
- 行尾：Windows 会提示 `LF will be replaced by CRLF`，无害。

## 6. 备份与恢复（"update backup" = 用户的口令）

用户说 **"update backup"** 就直接做，不用再问：
1. `python scripts/export_config_backup.py` → 写 `airtable-backup/field-config.json`（字段规则、品牌语气、选择规则、类目偏好、合规、prompt_ref 列表、ERP 翻译表 erp_field_map/value_map/category_map、set_rollup_fields、pim_taxonomy、collection 提示词、extract 配置、app_settings）和 `airtable-backup/field-prompt-versions.json`（每个范围的全部发布版本）。**这是配置的唯一 git 副本**，没有自动任务。恢复：`--restore`（按各表主键 upsert；不会发布/部署）。
2. `python scripts/regenerate_all_in_one.py` → 刷新 `sql/ALL_IN_ONE.sql`。
3. `git status` / `git diff --stat`，只提交有变化的文件；汇报行数和被移除的东西。
- **不备份 Airtable**（用户 2026-11-19："只需要 supabase 的，airtable 的不用"）；`airtable-backup/` 里其余 JSON 停在最后一次导出，（`export_airtable_config.ps1` 已在 2026-12-02 删除。）其中 `prompt-rows.json`（2026-11-20）是 2026-11-24 已删除的旧 `prompt_rows` 表的最后一份快照，只作历史存档，**不再刷新**，也不要用它恢复（对应的表和函数都没了）。`sql/00_README.md` 的"灾难恢复"表已改成指向 `export_config_backup.py`。
- 备份文件里没有机密（只含配置文本和 `r2_image_base` 这类公开设置）。
- 数据库回滚快照表（**确认无误后可删**）：`_bak_erp_20261123_*`（4 张，ERP 切换前的产品/关系/属性/标识，用户要求保留）、`_bak_pim_before_erp_only`（`sql/171` 清理前）、`_bak_prompt_rows_20261124`、`_bak_prompt_docs_20261124`（旧 prompt 体系删除前）、`_bak_generation_items_20261124`、`_bak_generation_batches_20261124`（Airtable 镜像表删除前，`sql/180`；这两张开了 RLS、API 不可达）。
- 灾难恢复整套流程见 `sql/00_README.md` 的"灾难恢复"一节和 `scripts/disaster_recovery.py`（其中涉及已删除功能的部分已过时）。

## 7. 测试

| 命令 | 覆盖 |
|---|---|
| `node scripts/test_content_import.mjs` | 260 项：New Arrival/New Template 解析、导入/导出往返、若干 SQL 文件的结构断言（读历史迁移文件） |
| `node scripts/test_listing_requirements.mjs` | Listing Requirements 的 `model.js` 纯函数 |
| Field Prompt Manager 的 *Test* / `listing-api field_test` | 单个型号逐字段真跑（草稿/已发布，不落库） |
| SQL 彩排 | 见 §2 |
| 浏览器端到端 | 在用户已登录的浏览器窗格里操作页面（agent 不能替用户登录，不要输入密码）；脚本里把邮箱文本替换掉再截图 |
- 没有 CI；没有对 `listing-api` 的自动化测试，靠上面几种手动验证。
- 测试里读历史迁移文件的断言，要按**当时的表名**写（例如 `sql/121` 里仍叫 `prompt_ref_taxonomy`，现在叫 `pim_taxonomy`）。

## 8. 排错速查

| 现象 | 看哪里 |
|---|---|
| 批次不动 / 进度卡住 | `select * from wf2_batch_status('<batch_id>')`；`batches.summary`（链错误）；页面的 stall-watch 会自动 `resume_chain`；手动：`listing-api {action:'resume_chain', batch_id}`（有租约保护，对健康批次无害） |
| 某个条目失败 | `batch_items.ai_responses->>'fail_reason'`、`last_raw`（带 `ERROR: …`）、`batch_issues`；Copy Table 的 *Sent to the API* 看发出的内容 |
| `required facts for Call 1 are empty` | 该字段 `plan_required_any_of` 的事实全空：检查产品 `description/long_description/features` 或套装的 `set_pieces` |
| `no product photo in R2 and Call 1 photo is Always attach` | 该型号在 `wholesale/` 没有照片；补照片，或把字段的 `plan_image_attempts` 改成 1 |
| `2-call mode but no Call 1 prompt for this field` | 字段 `mode=plan` 但没有 `plan_system_prompt` |
| `Edge Function returned a non-2xx` / `WORKER_RESOURCE_LIMIT` | 并发太多（单独重跑通常通过）；看函数日志 |
| 页面报 410/Unknown kind | 调了已删除的旧动作（旧 Upload Catalog、旧 catalog kind、旧 prompt 同步动作） |
| ERP 写入慢/超时 | 分块（25/40）；冷启动第一块可能 >8 秒，页面会重试一次；Management API 路径无此限制 |
| 页面能打开但数据为空 | 多半是没登录/角色不够（看控制台 401/403）；或 RLS（新表只给 service_role，页面必须经函数） |
| 想知道"某个表被谁用" | 在 `appendix/sql-functions.txt` 里搜；或 `select proname from pg_proc where prosrc ilike '%<表名>%'` + 在 `supabase/functions`、`web` 里 grep |

## 9. 常用查询

```sql
-- 一个批次的进度与失败原因
select workflow2_status, count(*) from batch_items where batch_id = '<id>' group by 1;
select model_number, ai_responses->>'fail_reason' from batch_items where batch_id='<id>' and workflow2_status='FAILED';
-- 某个条目当时发给模型的内容（按字段分节）
select ai_responses->>'sent_system_prompt', ai_responses->>'sent_user_message' from batch_items where id = '<item id>';
-- 哪些规则对 (Wayfair, Seating, Living Room Set) 生效、各来自哪层
select field_rules_resolve('WFAIR','Seating','Living Room Set') -> 'sources';
-- 套装主型号读到的事实（含按组件 JSON）
select field_test_context('WFAIR','5919-71*5') -> 'facts';
-- ERP 待写入情况 / 孤儿
select erp_status();  select erp_orphans();
-- 某型号的照片 key
select r2_photo_key('9050TPE-1SL');
```

## 10. 踩过的坑（浓缩）

1. **Bash 工具会把反斜杠减半**：含正则/反斜杠的代码用 Write/Edit 工具写文件，不要 heredoc 或 `python -c`；改完用 `grep -rlP '\x08' web scripts supabase sql` 扫控制字符。
2. **零上下文补丁换行错位**（见 §4）。
3. **`field_prompt_rules` 直改会绕过草稿/版本**；改了公共解析函数要 `fp_draft_sync_functions()`。
4. **`create or replace view` 只能末尾加列**。
5. **PostgREST 8 秒**：大 delete 因自引用外键无索引超时，改用 `truncate`；大 RPC 分块。
6. **Pages 的 `.html` → 无扩展名 308**，验证要 `curl -L`。
7. **页面里 `await`/事件顺序**：`document.title`、tour `?v=` 缓存等小细节，改完要在已登录的浏览器里实际点一遍。
8. **别人的会话在同一目录工作**：看到 `web/` 下的未提交改动先别动；部署前确认只有自己的提交在 HEAD。
9. **用户明确要求时才**在生产里开批次/删数据；被权限分类器拒绝的动作不要换种方式绕过。
10. **页面语言**：中文是用户的默认；说明文档/截图里常见中英混合（`data-zh` + 英文原文）。
