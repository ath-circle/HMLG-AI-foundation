# 02 · ERP 产品资料导入（ERP Catalog Upload）

> **一句话**：产品数据只来自 ERP 的 "Catalog Report By Master" 导出。浏览器解析 xlsx → 原样存进 `erp_catalog_raw` → 用"翻译规则表"把需要的列写进产品表。以后接 ERP API，走同一个入口函数。

## 1. 位置与入口

| 项 | 值 |
|---|---|
| 页面 | `https://ai.homelegance.work/erp-upload/`（`web/erp-upload/index.html`）；首页"Shared product data → ERP Catalog Upload"，只对 editor/admin 显示 |
| 后端 | Edge Function `import-catalog`（只做转发+分块+鉴权；解析在浏览器） |
| 数据库 | `sql/150`（raw、changes、映射表、ingest/diff/apply）、`151`、`153`（写入器）、`157–163`、`170`（宽视图）、`171`（ERP 为准） |
| 角色 | editor / admin（`EDITOR_ROLES`），其余 403 |

![ERP 页面](images/02-erp-upload.jpg)

## 2. 技术框架

### 2.1 输入文件
- ERP 导出的 `Catalog - <时间戳>.xlsx`（"Catalog Report By Master"）。**表头不在第 1 行**：上面有标题行和运行时间行，页面自动找表头行（检测"非空单元格最多的一行"，commit `42bcca4`）。
- 约 162 列（一次导出里 `Single`、`Master`、`CBF` 等表头会**重复**）：重复表头自动改名——第二个 `Master` 叫 `Master (2)`，第二个 `Single` 叫 `Single (2)`，第二个 `CBF` 叫 `CBF (2)`。库里一共出现过 152 个不同的键。
- **价格列**（`Unit Price`、`Promotional Price`、`Level Price`）不在 Report By Master 里；只有较早的带价导出里才有。所以价格基本是空的（2026-11-24 实测 393 个产品有 `unit_price`；只有带价格列的导出才会更新价格）。
- 成本/供应商/工厂列（FOB Cost、Avg Landed Cost、Vendor、Factory …）只留在 raw 里，**只有 service_role 能读**。

### 2.2 浏览器端解析（`web/erp-upload/index.html`）
- SheetJS 解析，选项 `cellNF:true`（保留 Excel 的数字格式，否则日期会变成序列号）；布尔值统一成字符串 `True`/`False`；每个单元格转成**文本**（和 Excel 里看到的一致）。
- 行按 200 行一块调用 `import-catalog` 的 `erp_ingest`；`file_hash` 用来识别同一文件重复上传。
- 抽样核对过：解析结果与库里 raw 逐格一致（20 行抽样、数字格式/日期/布尔都对）。

### 2.3 三步页面流程（对应三个后端动作）
1. **存入 ERP 原始表** → `erp_ingest(rows, file_name, file_hash)`：只写 `erp_catalog_raw` 和 `erp_catalog_changes`，**不动产品表**。
2. **看这次会改什么** → `erp_status()`（总行数、型号数、待写入的型号数、待更新组件的套装数、最新文件）+ `erp_diff(sample=1500)`（逐字段"一致/会改变/现在为空而 ERP 有值/ERP 为空"，抽样以避开 8 秒超时）。
3. **写入产品资料** → 反复调用 `erp_apply_catalog(25)`（每次 25 个型号）直到 `remaining=0`，再反复 `erp_apply_relations(40)`（每次 40 个套装）。页面对第一次冷启动失败会重试一次。

### 2.4 原始表 `erp_catalog_raw`
- 主键语义：`(master_model, single_model)` 唯一。`row_kind` 是生成列：`master_model=''` → `SINGLE`（普通单品）；`single_model=''` → `MASTER`（套装/款式主行）；否则 `COMPONENT`（某套装下的一个组件）。`model_number` 是生成列（`single_model` 优先，否则 `master_model`）。
- `raw`：每个非空 ERP 单元格，键 = ERP 表头。`row_hash` = 整行 md5（变更日志用）；`apply_hash` = **只含映射列 + QTY/UPC/Need Assembled** 的 md5（库存量、最后销售日变化不会让行变成"待写入"）。`applied_hash`/`rel_applied_hash` = 上次写入产品表/关系表时的 `apply_hash`；"待处理" = 两者不相等。
- 改了 `erp_field_map` 之后**必须运行 `select erp_rehash()`** 重新计算 `apply_hash`。
- `erp_catalog_changes`：只记变化的格子（old/new）。
- 2026-11-24 实测：`erp_catalog_raw` 11721 行（MASTER 1981 / SINGLE 2357 / COMPONENT 7383），5697 个型号。数字会随每次上传变化，现值用 `appendix/snapshot.sql` 查。
- 宽视图 `erp_catalog_wide`（`sql/170`）：把 `raw` 展开成 152 个真实列（Excel 顺序，重名列带 `(2)`），方便人用 SQL/Supabase 表格直接看；它只是视图，`erp_catalog_raw` 才是存储。service_role 专用。

### 2.5 翻译配置（数据驱动，改行不改代码）
- `erp_field_map`（43 行）：ERP 列 → 产品字段键（`description`、`long_description`、`categories`、`collection`、`setup_size`、`carton_dimension`、`cbf`、`gross_weight`、`net_weight`、`pcs`、`freight`、`fabric_*`、`country`、`unit_price`、`promo_price`、`features`（Bullet Point 1–15，`slot` 1..15）、`additional_dimensions`（Additional Dimension 1–10））。完整清单：`appendix/erp_field_map.md`。
- `erp_value_map`：对某 ERP 列做"精确值替换"（例如国家的另一种写法）。目前 **0 行**（样本里没有需要）。
- `erp_category_map`：ERP 类目文本 → PIM 类目/品类（见 `03`）。

### 2.6 写入器（`sql/153`）
- `erp_apply_catalog(limit)`：挑出待处理行 → `erp_catalog_payload(ids)`（把一个型号的多条 ERP 行按型号聚合成一个对象，`sql/161` 优化过）→ 调 `erp_write_products(rows)`。
- `erp_write_products`：upsert `product_info_master`；写 `product_identifiers` / `product_upc_codes`；解析 `Setup Size` 和 `Additional Dimension` 成 `product_attributes`（`source_method` PARSER；`DIRECT` 是 ERP 直接给的值）；派生 `variant_group_key`；推导分类（`erp_taxonomy_resolve`）；`assembly_required` 取 ERP 的 `Need Assembled`（每次 apply 重设）。
- `erp_apply_relations(limit)` → `erp_write_relations`：把 ERP 的套装结构写进 `product_relations`（`COMPONENT`，含数量），**替换**该套装库里已有的组件（ERP 不再列的旧组件关系会被删除），然后同步套装标签（`apply_bundle_set_labels`）。
- **UPC**：只取 `UPC Code Type = HMLG` 的那条写进 `product_info_master.upc`；ERP 里带类型的全部 UPC（HMLG/WFAIR/AMZLEX…）写进 `product_upc_codes`（2026-11-24：12354 条）；两个 UPC 反查函数都搜这张表。`master_upc`（多箱码）ERP 没有，保持原样；两者互斥。

## 3. 业务逻辑（用户定的规则）

1. **ERP 是唯一来源。** 从 `sql/171` 起：ERP 单元格为空 → 产品里对应字段**被清空**（以前是"空不清值"，会让旧数据残留，`sql/171` 之前的旧版文案/页面提示已修正，commit `c2b20aa`）。例外：已被 New Arrival 导入过文案的 `long_description`（`long_description_imported=true`）不被 ERP 覆盖。
2. **`long_description` ← ERP `Product Romance`**（用户 2026-11-20 选的，不用 `Features & Benefits`）。
3. **特点（features）← Bullet Point 1–15**（页面里叫 Bullet Point，ERP 导出里没有 Features 1–10 的网站列）。库里 `features` 就是 ERP 的 Bullet Point，**不存任何合并/推导值**（`sql/173` 去掉了"把组件特点按字母序并入套装"的旧逻辑）。
4. **价格**：`unit_price`/`promo_price` 只在带价格列的导出里更新；目前基本为空。
5. **assembly_required** 以 ERP `Need Assembled` 为准，**保持现状**；ERP 的标志与 Bullet 文字矛盾的行（"标 False 但 bullet 写 Assembly required"，约 500 个）用户明确说**不处理、不要再提**。
6. **套装识别**：ERP 里 `Single (2)` 为 `False` 的 MASTER 行 = 套装主型号（2026-11-24 实测 1980 个，另有 1 个该列为空）。**但不能只靠结构判断**：886/1981 个有组件的主型号（2026-11-24 实测），描述以 "(2)" 这类开头——是一个商品分多箱（如 "(2) Writing Desk with Hutch"），不是真套装；所以分类规则里保留了描述条件（见 03）。
7. **套装的空字段不入库**：套装 `Bullet Point 2` 为空时，生成读取阶段每个空事实变成 `{组件型号: 值}` 的 JSON（`ai_facts_fill`，见 `06`）。`set_rollup_fields` 表保留但全部停用。
8. **清理孤儿**：不在 ERP 里的产品（旧 catalog 导入的）已于 2026-11-23 清理：`erp_purge_orphans`（`sql/163`）先删了没有历史的 2156 个，当时另有 202 个有历史的保留（196 个有批次条目、34 个有 generation_items、6 个是保留套装的组件）。2026-11-24 实测 `erp_orphans()` = 0：库里的 5697 个产品全部在 ERP 里。**以后再来全量导出时先 `select * from erp_orphans()` 看，再 `select erp_purge_orphans(true)` 预演。**
9. **非 ERP 字段清理**：`erp_clear_non_erp()`（`sql/171`）把"ERP 没有对应列的值"清空（3903 个产品被改，备份在 `_bak_pim_before_erp_only`）；其中 `mbs_type` 已清；`additional_product_info`（361）、`selling_features`（367，来自 New Arrival 导入）、`long_description_imported`（103）**用户说先留着，等他确认来源**。

## 4. 使用流程（给操作者）

1. 从 ERP 导出 "Catalog Report By Master"（尽量带 `Unit Price`/`Promotional Price` 列，否则价格不会更新）。
2. 打开 `/erp-upload/`，选择文件 → **"存入 ERP 原始表"**（几十秒；这一步不改产品）。
3. 点 **"刷新状态"**、**"预览变化"**：看"待写入型号数"和各字段"会改变 / 现在为空 / ERP 为空、写入后会清空"。
4. 点 **"写入产品资料"**：页面循环分块写入（可重复点，已写过的行会跳过）。
5. 写完后 `select erp_orphans()` 看是否有不在 ERP 里的产品；全量导出后可用 `erp_purge_orphans`。
6. 新类目出现：先看 `erp_taxonomy_diff()`，必要时在 `erp_category_map` 加规则（见 03）；`pim_taxonomy_sync()` 会自动把新类目补进 `pim_taxonomy`。

## 5. 特别点 / 特别需求（来自用户）

- "一切以 ERP 为准"；"之后用完整 ERP 导出重新覆盖，ERP 里没有的产品保留不删"（后来改为清理没有历史的孤儿）。
- 图片：**不再用 catalog 的照片**（`product_assets` 7 万条网站图片已清空并删表），只用 R2（见 04）。
- 之后要接 **ERP API**：新增一个 Edge Function 调同一个 `erp_ingest`，用 ERP 的 `Modify Time` 做增量即可，不需要改 apply 层。
- 用户希望 raw 能"和 Excel 一样"看——所以有了 `erp_catalog_wide`。

## 6. 通用适配点（重构 / 换数据源时直接复用）

| 可复用件 | 为什么通用 |
|---|---|
| "原样存 raw（JSONB）+ 翻译表 + 声明式 apply"三件套 | 换 ERP/PLM/供应商表都一样：只换 `erp_field_map` 和表头名，写入器不变 |
| `apply_hash` 只含"被读取的列" | 避免噪声列（库存、时间戳）触发无意义写入；任何增量同步都适用 |
| 分块 apply + `remaining` 计数器 | 绕开 PostgREST 8 秒限制；浏览器只需循环调用 |
| 浏览器端解析大文件 | 绕开 Edge Function 的 CPU 上限（真踩过 `WORKER_RESOURCE_LIMIT`） |
| `erp_diff` 抽样预览 | 写入前给人看"会改什么"，避免盲写 |
| `erp_orphans / erp_purge_orphans(dry_run)` | 切换数据源后清历史数据的安全套路（先预演、保留有外键历史的行） |
| 重复表头自动改名规则 | 任何 Excel 源都会遇到 |

## 7. 验证与已知问题

- 验证：样本文件逐格比对；apply 前后 `erp_taxonomy_diff()` 零差异；回滚演练（`_bak_*` 快照表）。
- **页面只能登录后使用**，agent 无法替用户登录——需要时让用户在浏览器窗格里登录，然后复用该会话（不要输入密码）。
- `erp_apply_catalog` 一次最慢出现过 24.8 秒（Management API 路径无 8 秒限制；页面路径有，所以分块 25）。
- ERP 若改型号名，按 `model_number` 字符串关联的表会对不上，要核对：`batch_items`、`reviewed_listings`、`r2_media_files`（范围外功能还有 `content_import_changes`、`mapping_rule_proposals`、`dropbox_media_links`）。
- `internal_category_code`（旧列）还被 `wf2_prepare_batch` 用，不能删；`product_style`/`product_type`/`pieces_per_carton`/`case_pack` 是旧 prompt 白名单遗留列，先留着。
- 4 张回滚快照 `_bak_erp_20261123_*` 按用户要求保留，不要删。
- 2026-11-24 提交 `12d5195` 修过这个页面里的一个脚本语法错误（它曾让"存入 ERP 原始表"按钮不可用）；以后改这个页面，上线前要在浏览器里把三个按钮都点一遍。
