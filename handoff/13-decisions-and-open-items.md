# 13 · 决策记录、未完成事项、已删除的东西

> **接手第一天读这份。** 它回答三件事：用户已经拍板了什么（不要再问、不要推翻）；还有什么没做/待确认；哪些东西已经被删除（别去找）。
> 范围：五个模块（ERP 导入、R2 照片、Supabase 各方面、Field Prompt Manager、Copy Table）。用户明确说 **Template Export 和 Prompt Assistant 不需要**，Dropbox Export 也不看——相关决策和待办一律略去，不要继续做。
> 模块标签：【ERP】【分类】【R2】【Supabase】【生成】（生成引擎，属于 Supabase 模块）【FPM】【Copy Table】【全局】。

## A. 用户已拍板的决策（按时间）

| 日期 | 模块 | 决策 | 为什么 / 如何应用 |
|---|---|---|---|
| 2026-10-08 | 全局 | `romance_copy` 全系统改名 **`product_description`** | 命名混乱（Walmart/Wayfair/Amazon 各叫各的） |
| 2026-10-12 → 11-24 | 全局 | 域名迁到 `ai.homelegance.work`；**分阶段脱离 Airtable**（Airtable API 月配额曾耗尽）；2026-11-24 用户确认不使用并指示"清理 Airtable"——代码、密钥、镜像表已清理（`sql/180`） | 见 01、06 |
| 2026-10-13 | 生成 | **Marketplace Collection Names 保留**（选 C） | 标题第一个词就是它；删了标题全变占位符 |
| 2026-10-14 | 生成 | Wholesale **Call 0**（collection 名称+文案）；属性用**每类目 Prompt**（方案 A，后并入字段规则） | 见 06 |
| 2026-10-15 | 生成 | **颜色变体默认开启**（页面不提供开关；`start` 请求带 `color_followers:false` 才会关） | 降本 |
| 2026-11-19 | FPM | 提示词改为 **Marketplace → Category → Field 三层、按属性继承、类目有层级**；每个字段**完全独立**、各选 1 次或 2 次调用；**不要共享计划**；用**模块**（选择规则/品牌语气/类目偏好/合规）拼提示词；**WORD_VALIDATION 弃用**；`【collection name placeholder】` 与 `Maverick_` 是故意的 | 见 05 |
| 2026-11-20 | FPM、Copy Table | 六个平台**全部开启字段流程**；Field Prompt Manager 上线（admin 编辑、editor 只读）；草稿/发布/回滚/按范围版本；Review Table（现 Copy Table）上线；"切换生产平台开关时保存要二次确认" | 见 05、07 |
| 2026-11-20 | ERP | **产品输入改为 ERP 导出，一切以 ERP 为准**；`long_description ← Product Romance`；之后全量覆盖，ERP 里没有的清理 | 见 02 |
| 2026-11-23 | R2 | **图片只用 R2**，不再要 catalog 照片；**价格先空**，等带价格列的数据再传 | 见 04、02 |
| 2026-11-23 | FPM、全局 | Field Prompt Manager / Listing 页只保留**六个平台**，去掉测试平台 | 见 05 |
| 2026-11-23 | 分类 | **分类**：内容表 `pim_taxonomy`/`marketplace_categories`，映射规则表 `erp_category_map`/`marketplace_category_routes`；`Sectional Set Packs → Sectionals`；没有品类 → `Other`；类目层用户说"之后再谈" | 见 03 |
| 2026-11-23 | ERP | **`assembly_required` 以 ERP `Need Assembled` 为准，保持现状；ERP 标志与 bullet 文字矛盾的行不处理、不要再提** | 用户明确 |
| 2026-11-23 | ERP | 4 张 `_bak_erp_20261123_*` 回滚快照**保留**；`erp_purge_orphans` 清了无历史的孤儿，当时保留有历史的 202 个（2026-11-24 实测已没有孤儿：`erp_orphans()` = 0） | 见 02 |
| 2026-11-24 | 生成 | **套装读取规则**：`Single (2)=False` 且 `Bullet Point 2` 为空 → 每个空事实变成 `{组件: 值}` JSON，缺值为空字符串（不加 `"-"` 之类）；有 `Bullet Point 2` 的按原样；`set_pieces` 带数量/类型/属性；**不存库** | 见 06 |
| 2026-11-24 | FPM | **删除 `bundle_components`**（选 A：`set_pieces` 带类型和数量）；套装规则合并进通用规则（保留 52 条确实不同的套装规则） | 见 05 §4 |
| 2026-11-24 | 生成 | **去掉"门槛 prompt"依赖**，清掉全部 22 条旧 prompt，并删除旧的 prompt 编辑/同步体系 | 见 06、05 |
| 2026-11-24 | 全局 | **Review Table 改名 Copy Table**；**Wholesale Content Generation → Wholesale Copy Generation**；**Product Content Generation → Marketplace Copy Generation**；首页按业务分组，范围外功能的入口隐藏；Listing Requirements 放进 "Content quality & prompts" | 见 00、07 |
| 2026-11-24 | Copy Table | admin 要能在表格里**展开看发给 API 的 system/user prompt 与 config** | 见 07 §4 |
| 2026-11-24 | 全局 | **交接范围**：只要五个模块；Template Export、Prompt Assistant 不需要，Dropbox Export 不看 | 本文件夹 |
| 2026-11-24 | Supabase | **安全收紧**：删除 `listing-api` 的 `diag` 动作（用户："不用 Airtable"）；`process` 只认函数自己的内部调用；reviewer 不能再直接改生成结果（`sql/179`，用户："看你建议"） | 见 `01b` §8 |
| 2026-11-24 | Supabase | **保留公开注册**（Supabase Auth `disable_signup=false`，用户明确决定）；**清理 Airtable**（用户指令） | 不要擅自关注册；Airtable 已清理，不要再引入 |

> 范围外模块（Wholesale 内容导入导出、Listing Requirements）的决策记录在 `extra-modules/` 的两份文档里，例如 New Arrival/New Template 导入的"J 共用 `long_description`、K 新列 `selling_features`、套装行只导属性、不把 approved 版推回网站"，这里不重复。

## B. 未完成 / 待确认（按优先级）

**需要用户拿主意**

1. 【ERP】**ERP API 同步**：等用户拿到 API 文档；做法 = 新 Edge Function 调同一个 `erp_ingest`，用 `Modify Time` 增量。
2. 【ERP】**价格**：只有带 `Unit Price/Promotional Price/Level Price` 的导出才会更新价格；目前 393 个产品有价（2026-11-24）。需要用户重新导出一份带价格列的全量。
3. 【ERP】**非 ERP 来源的字段要不要清**：`additional_product_info`（361 个产品）、`selling_features`（367，来自 New Arrival 导入）、`long_description_imported`（103）——用户说"先留着，等我确认来源"。
4. 【ERP】**Bullet Point 数据缺口**（2026-11-24 实测，`product_info_master.features` 为空 = 没有任何 Bullet Point）：全库 5697 个型号里 2525 个没有特点；1981 个套装中，自己没有特点的 957 个、**所有组件都没有特点的 724 个**、其中**自己也没有的 25 个**（这 25 个无论怎么生成都拿不到特点）、至少一个组件没有特点的 1530 个；缺特点的组件共 1488 个（现值用 `appendix/snapshot.sql` 查）。这是 ERP 数据缺口，只能让 ERP 补。2026-11-23 导出过一份清单：`reports/sets_with_empty_component_bullets.xlsx`（两个 sheet：套装、需要补的组件；未入库，数字与今天的实测略有出入，要最新的就重新查询）。用户的目标是"每个型号都有完整的 Bullet Point 1–20"。
5. 【分类】**平台类目层**（`marketplace_category_routes` 89 行 + `marketplace_categories` 里重复的 `internal_category/item_type` 两列）：用户说之后再谈，**不要擅自合并**。
6. 【Supabase】**安全收紧（2026-11-24，用户同意后已做；详见 `01b-supabase-reference.md` §8）**：
   - 已做：删除 `listing-api` 的 `diag` 动作（用户不使用 Airtable）；`process` 动作只接受函数自己的内部调用；reviewer 不能再直接改生成结果（`sql/179`：5 个写入类 RPC 只剩 service_role，`batches`/`batch_items`/`batch_field_values`/`batch_issues` 只剩读策略）。
   - **公开注册按用户决定保留**（`disable_signup=false`）。后果：新注册账号能写 `mapping_review_notes`（Template Export 遗留的备注表，`using (true)`），影响很小；要堵上只需一条迁移把它的写策略改成要求有效账号，**没做，等用户说**。
   - 还没复核：17 张表对 `anon` 公开可读（只凭公开 key），"其中有没有不该公开的内容"没人看过。
   - 3 张 `_bak_*` 快照表没开 RLS（已 revoke API 权限，不可达）；1 个 `example.com` 的无角色测试 Auth 账号（2026-09-18 建，从未登录）。
   - （Auth 的 Site URL / Redirect URLs 已确认配好。）

**可以做（没被禁止，也没被要求）**

7. 【R2】**照片覆盖率**：472/5697 个产品有可用照片（2026-11-24）。需要持续往 `wholesale/` 补照片；或放宽字段的"必须带图"（`PHOTO_REQUIRED=0` 只是让缺图时变成纯文字调用，见 `01b` §6）。
8. 【Supabase】**清理候选**（每一项先 `grep` 引用，再写迁移文件，再部署）：
   - `marketplaces` 表现有 23 行 = 6 个营业平台 + `EXTRACT` + `HD_ITEM_CREATE`/`HD_SUPPLY_CHAIN`（模板导出的子平台，0 批次）+ `WEB`（旧 Website 流程，55 个历史批次）+ **13 个测试平台**（`Home Depot-test…1103` ×7、`Overstock-test1030`（16 批次，另有 5 条字段规则）、`Overstock-testset1102`、`Wayfair-test1002`、`Wayfair-test1111`、`Wayfair-xingyuan`、`Wayfair-xingyuanb`，各自挂着 1–16 个历史批次，要删就得先决定这些批次怎么处理）；`field_prompt_rules` 里 `Overstock-test1030` 的 5 行。
   - `_bak_*` 回滚快照表（确认无误后删，或补 RLS）。
   - `prompt_versions`/`prompt_version_scopes`（历史）以及 `prompt_*` 发布/退役 SQL 函数：`wf2_next_items` 等仍 join 它们，要先改函数。
   - `listing-api` 里不会再走到的旧代码：`handleProcess` 后半段、`runValidationWithRetries`、`handleProcessWebsite`（`WEB`）、遗留动作 `save_reviewed`/`create_bundle_masters`/`create_missing_sets`。
   - **Airtable 已清理**（2026-11-24，用户指令"清理 Airtable"）：listing-api v136 没有任何 Airtable 代码；`_shared/item-queue.ts`、`gen-mirror.ts` 已删；`AIRTABLE_API_KEY`/`AIRTABLE_BASE_ID` 已删；`generation_items`/`generation_batches` 已删（`sql/180`，备份 `_bak_generation_*`）。**网页、Guide、脚本也已清理**（2026-12-02，提交 `b284151` / `78ae6dc` / `d87712a`，已部署）：生成页、首页卡片、两份 Guide 里的 Airtable 链接和文案没有了（“打开结果”现在去 `/review/?batch=<批次 id>`），页面不再收发 `airtable_batch_id`，3 张 Airtable 截图和 5 个只服务 Airtable 的脚本已删，`docs/`、`sql/00_README.md`、`disaster_recovery.py` 加了“Airtable 已不用”说明。**还剩**：① Template Export 页面和首页卡片（它唯一的动作 `save_reviewed` 现在返回 410，页面留不留等用户决定，没动）；② `disaster_recovery.py` 里的 Airtable 阶段（没删，因为不建真实项目没法测试）；③ `README.md` 里的 Airtable 描述（别的会话有未提交改动，没碰）；④ `airtable-backup/` 里冻结的 Airtable 快照；⑤ 用户本机 `.env` 里的 `AIRTABLE_PAT`（建议在 Airtable 后台吊销该令牌）。
   - 页面残留：账号页里已过时的角色对照表；两个生成页源码里提到 Sync Prompts 的几行注释（文案键已删）；Listing Guide 的“Manage prompts”几章（改/新增 Prompt、同步 Prompt、退休 Prompt）还在讲 2026-11-24 已删除的 Prompt Assistant；Marketplace Copy Generation 页 admin 多平台选择里的自由输入 "Other…"（现在输入任何固定列表以外的名字，`handleStart` 都返回 400 "is not a marketplace"，输入框已经没用）。
   - 旧列：`internal_category_code`（`wf2_prepare_batch` 还在用，要先改函数）、`product_style`/`product_type`/`pieces_per_carton`/`case_pack`（旧 prompt 白名单遗留）。
   - 旧脚本 `scripts/build_wholesale_attribute_prompts.py`、`scripts/split_prompt_rows_to_fields.py`（**再跑会覆盖页面里的手工修改，别跑**）；`docs/ARCHITECTURE.md`/`SCHEMA.md` 里已删除功能的章节（顶部有"已删除"提示，章节没有逐段重写）。
9. 【分类】10 个产品没有 ERP 类目（只走平台默认）；`Other` 品类占比不小，想要专门 prompt 就加 `erp_category_map` 规则。
10. 【生成】**颜色变体没有 prompt 时的路径没在线上跑过**（06 §6，只有 `schemaFromCopy` 做过单元测试）；建议用户自己跑一个包含颜色变体对的小批次验证。
11. 【Copy Table】没做：Realtime 刷新、follower 带人工修改、旧数据迁移、`v_generated_results` 叠加人工修改。
12. 【范围外】Wholesale 的 Accent/Lighting/Media/Occasional 属性提示词没有人工答案验证过；用户还没用真实文件在线上点过一次完整的 Content Import。

**仓库状态**

13. 本地 `main` 领先 `origin/main` 30 个提交（2026-11-24 写完这份文档时；`git rev-list --count origin/main..main` 可重算），**未推送**（用户决定，不要自己推）。
14. 工作区里有别的会话未提交的改动（`git status`：十来个 `web/*.html` 的头部改造、各种 `_t.html`、`reports/`）——不要带进自己的提交，也不要部署；部署 web 用 `HEAD` 的干净 worktree。别的会话也会往 `main` 提交（例如 `12d5195` 改了 ERP 页），动之前先 `git log` / `git status`。
15. `handoff/` 文件夹本身没有提交 git（用户要的是"一个文件夹"）。

## C. 已经删除的东西（别去找）

| 删除了什么 | 何时 / 为什么 |
|---|---|
| **旧的整套 prompt 编辑/同步体系**：一个叫 Prompt Assistant 的编辑工具（页面、函数、`scripts/prompt-assistant/`、`prompt_assistant_docs` 表、`assistant_*` 函数）、`sync-prompts` 函数、`listing-api` 的 `sync_prompts` 动作、两个生成页的 "Sync Prompts" 按钮、`prompt_rows`/`prompt_settings` 表（22 条 prompt 行备份在 `_bak_prompt_rows_20261124`、`_bak_prompt_docs_20261124`） | 2026-11-24，`sql/178`；所有平台走字段规则，prompt 不再手写发布。仓库里再看到相关字样一律是遗留，忽略 |
| **"门槛 prompt"依赖**（`wf2_next_items` 要求有 prompt 才放行） | `sql/177` |
| `product_info_master.bundle_components`、`wf0_refresh_bundle_components` | `sql/176`；换成读取时的 `set_pieces` |
| 套装"存库的合并值"（`set_rollup_fields` 全部停用；`sql/171` 的 `erp_clear_non_erp()` 清掉了没有 ERP 来源的已存值，回滚快照是 `_bak_pim_before_erp_only`）、"特点按字母序并入套装"的旧逻辑（`sql/172` 已被取代） | `sql/171–174` |
| **旧网站导出/Catalog 上传链**：`wf0_import_website_export`、`wf0_import_bundle`、`wf0_import_images`、Marketplace Copy Generation 里的 "Upload Catalog" 标签（只剩一段"已停用"提示，见 `images/04d`）、`scripts/import_01/02/03_*.ps1` | 提交 `70849e2`：`sql/154` 删函数；`sql/153` 是取代它们的 ERP 写入函数 |
| `product_assets`（7 万条网站图片链接）：`sql/158` 清空、`sql/169` 删表；`field_prompt_versions`（被 `field_prompt_scope_versions` 取代）、`prompt_code_remap`：`sql/169` | 2026-11-23 |
| `category_crosswalk`、`bundle_is_real_set()`、`prompt_ref_taxonomy_sync()`（旧的类目对照与套装判定，换成 `erp_category_map`） | `sql/167` |
| 9 个网站独有列（`product_url`、`promo_expire_on`、`oversea_direct_price`、`confirmed_raw`、`estimated_raw`、`availability_raw`、`factory_item_no`、`field_provenance`、`primary_source_record_id`） | `sql/155` |
| Field Prompt Manager 里的测试平台选项（现在只列 Global + 六个营业平台） | 2026-11-23 |
| `scripts/export_prompt_rows.py` → 被 `scripts/export_config_backup.py` 取代（"update backup" 的第一步） | 2026-11-24（删除时不小心让备份例程断了，已补回） |
| Airtable 作为备份对象 | 2026-11-19 起不再备份 Airtable |
| `listing-api` 的 `diag` 动作（Airtable 诊断，无鉴权） | 2026-11-24，`listing-api` v134 |
| `listing-api` 的整个 Airtable 层（读写、`ItemQueue`、镜像、`save_reviewed` 读取、collection 名推送）、`_shared/item-queue.ts`、`_shared/gen-mirror.ts`、`AIRTABLE_API_KEY`/`AIRTABLE_BASE_ID`、`generation_items`/`generation_batches`、`wf3_save_reviewed_listings()` | 2026-11-24，`listing-api` v136 + `sql/180` |
| `anon`/`authenticated` 对 5 个写入类 RPC（`wf2_write_result` 等）的执行权，以及对 `batches`/`batch_items`/`batch_field_values`/`batch_issues` 的 INSERT/UPDATE 策略 | 2026-11-24，`sql/179`（回滚办法在文件头） |

## D. 别当作问题上报的

- `WORD_VALIDATION` 已弃用（线上 secret = 0；长度只是给模型的目标）；`【collection name placeholder】`、`Maverick_` 之类下划线 collection 名是故意的。
- ERP 的 `Need Assembled` 与 bullet 文字矛盾（用户："以 ERP 为准，保持现状，先不管，不要再提"）。
- `batches.status` 一直是 IN_PROGRESS（真正进度看 `wf2_batch_status`）。
- 迁移编号重复（`145`、`14/15/46/65–70/75–77` 各有两个文件）互不依赖。
- Wholesale 的颜色变体 follower 对 `review_required` 的处理（放回正常路径）。

## E. 给接手者的沟通建议

- 用户习惯用中文，给**结论 + 要点**，不爱长篇；需要他决策时，把选项和你的推荐摆出来（A/B），不要问他不关心的细节。
- 他很在意"什么时候该找我、什么时候你自己做"：**例行操作自己做，破坏性/不可逆的先确认，已经拍板的别再问。**
- 他会让你在浏览器窗格里验证（他登录后你不要输密码）；验证结果要给"证据"（计数、截图、测试通过数），而不是"应该可以"。
- 发现新问题时，先说是不是你这次改动引起的，再给修复；发现安全问题先报告，不要擅自改线上函数/配置。
