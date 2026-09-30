# SQL 架构 · 执行说明

## 闭环检查（写 SQL 之前的最后确认）

| # | 场景 | 状态 | 靠什么闭环 |
|---|---|---|---|
| 1 | 新品到货上架 | ✅ 完全闭环 | source → batch → field_values → 导出 |
| 2 | 同型号上多个平台 | ✅ 完全闭环 | 两个 batch 读同一份主档，产品事实零复制 |
| 3 | 一个批次跨多个分类 | ✅ 已修复 | `batch_items.template_version_id` + `mapping_set_id` |
| 4 | 变体主从（跨批次） | ✅ 已修复 | `product_marketplaces.variant_role` |
| 5 | 套装带出组件信息 | ✅ 完全闭环 | 确定性映射字段：`product_relations` + `AGGREGATE_RELATION`。AI 文案的事实/taxonomy：`bundle_components` + `derive_product_taxonomy()`（sql/88，2026-09-30，见下） |
| 6 | 工厂发来更新版资料 | ✅ 完全闭环 | `fact_hash` + `field_hashes` 字段级 diff |
| 7 | 上架后改价改图 | ⚠️ **结构够用，流程未设计** | `batches.batch_type` 已占位；上次发出的值可从历史 `batch_field_values` 查到（已建索引）。真要做时只需写流程，不改结构。 |
| 8 | 新增一个 marketplace | ✅ 全 INSERT | 见 v5 §9 |
| 9 | 规则从确定性换成 AI | ✅ 同一行改列值 | `mapping_rules` 是带判别列的联合结构 |
| 10 | 新增 AI 生成规则 | ✅ 全 INSERT | `source_type = GENERATED` |
| 11 | 多员工并发 | ✅ 三层防护 | `assigned_to` / `locked_by` / `updated_at` 乐观锁 |
| 12 | AI 看不到成本供应商 | ✅ 物理隔离 | `internal_only_info` + `v_product_for_ai` 视图 |

**唯一未完全闭环的是 #7**，而且是流程未设计而非结构不足——`batch_type` 占位列已加，
历史值查询索引已建。真要做上架后维护时，加的是 RPC 和 VBA 界面，不是表。

**#5 直到 2026-09-30 之前只对确定性映射字段闭环**：`AGGREGATE_RELATION` 走的是
`mapping_rules` 那条固定字段导出管线（比如汇总重量/件数写进平台模板列），跟 Call 1/Call 2
用的 facts/attributes 白名单是两条不同的路——后者当时对 bundle 是完全空白的，一个 master
行（如 `8517PWT*2`）自己的 `long_description`/`features`/`fabric_type` 基本是空的，内容
全在 component 单品身上。`sql/88_bundle_component_rollup_and_taxonomy.sql` 补上了这半
条闭环：新增 `product_info_master.bundle_components`（jsonb，每个 component 的结构化
facts）由 `wf0_refresh_bundle_components()` 生成，`wf0_import_bundle()` 每次导入 Bundle
表后自动刷新；`derive_product_taxonomy()` 同时也会把确认在 bundle list 里的 master 的
`internal_item_type` 改成对应的 "<部门> Set"（原来要么是 null，要么被误标成单件类型，比如
2 件套沙发显示成 "Sofas"）。只覆盖已经在 `product_relations` 里定义了 component 的 master；
还没定义 component 的那批（目前 992 个）不受影响，也没法受影响——见 `docs/SCHEMA.md`
"What's in this product's master/bundle set?" 和 Known drift 里的完整记录。

那 992 个里，如果是 `root*2`/`root*3`/`root*2PW`/`root*3PW` 这四种固定命名、且对应单品
（`-1`/`-2`/`-3`，PW 同理）已经在目录里，`sql/89_create_bundle_master_from_rule.sql` 的
`wf0_create_bundle_master()` 可以直接按规则创建 master 行本身（不是补组件关系，是行都
没有）——建完自动跑上面那两个函数，一步到位。网页版在 Upload Catalog 页最下面。这条规则
不覆盖卧室/餐厅那种 `*4`/`*9` 式的组合码（那些是查表不是公式，见 `docs/SCHEMA.md`）。

---

## 文件执行顺序

**必须按编号顺序执行**，文件之间有外键依赖。

```text
01_foundation.sql          扩展 · 公共函数 · 用户角色表
02_dictionary.sql          内部字典 3 张
03_marketplace.sql         平台与分类 2 张
04_source.sql              源与存证 2 张
05_product.sql             产品事实 6 张
06_template_fields.sql     模板与字段 2 张
07_rules.sql               版本化规则 5 张 + 补上循环外键
08_batch.sql               批次执行 4 张
09_views_guards.sql        视图 · 不可变触发器 · 配置校验函数
10_rls.sql                 行级安全策略
11_seed.sql                种子数据（平台 · 转换原语说明 · 示例字典）
```

### 在 Supabase 里执行

方式一 —— SQL Editor 逐个粘贴执行（最简单）：

```text
Dashboard → SQL Editor → New query → 粘贴 01 → Run → 依次到 11
```

方式二 —— CLI 迁移（推荐用于版本管理）：

```bash
supabase migration new foundation
```

把每个文件内容拷进生成的迁移文件，然后：

```bash
supabase db push
```

### 全部重来

```sql
DROP SCHEMA public CASCADE;
CREATE SCHEMA public;
GRANT ALL ON SCHEMA public TO postgres, anon, authenticated, service_role;
```

---

## 表清单（24 张业务表 + 1 张用户表）

```text
基础     app_users                                              1
源存证   source_files · source_records                           2
字典     canonical_fields · attribute_label_aliases
         category_crosswalk                                      3
产品事实 product_info_master · product_attributes
         product_relations · product_assets
         product_identifiers · product_marketplaces              6
平台     marketplaces · marketplace_categories
         marketplace_fields                                      3
规则     template_versions · mapping_sets · mapping_rules
         value_mappings · prompt_versions · selection_rules      6
批次     batches · batch_items · batch_field_values              3
日志     batch_issues                                            1
                                                          ─────────
                                                              25 张
```

---

## 命名与约定

```text
主键         一律 id UUID DEFAULT gen_random_uuid()
时间戳       created_at / updated_at 均为 timestamptz DEFAULT now()
更新时间     由 trg_set_updated_at 触发器自动维护
软删除       active BOOLEAN DEFAULT true，不物理删除被引用的配置
平台原文     以 _raw 结尾的列一律保留平台/来源的原始写法，不做清洗
乐观锁       所有可被多人编辑的表都有 updated_at，提交时带上比对
```

### 哪些用了 CHECK 约束，为什么

```text
用 CHECK（封闭集合，新增值本来就要改代码）
  mbs_type · storage_type · mapping_rules.source_type
  transform_code · requirement_level · match_type · selection_mode

不用 CHECK（开放集合，新增平台/新增业务时会长出新值）
  identifier_type · asset_type · issue_type · relation_type
  data_type · record_type · listing_status
```

这个区分是刻意的：**加一个平台不该需要 ALTER TABLE，
但加一个转换原语本来就要写执行器代码**，用 CHECK 把这个耦合显式化。
