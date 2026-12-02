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

**必须按编号顺序执行**，文件之间有外键依赖。`01_foundation.sql` 到 `11_seed.sql`
是最初的地基（建表），之后每个功能都是一个新编号的文件——**现在一共 103 个
`sql/NN_*.sql` 文件**，不是只有 01–11。这份 README 不会逐个列出后面 90 多个文件
（文件名本身够说明意图），但重建时是从 01 一路跑到最新那个，不是跑完 11 就结束。

⚠️ **少数编号被两个互不相关的改动同时占用过**（`14`/`15`/`46`/`65`/`66`/`67`/
`68`/`69`/`70`/`75`/`76`/`77` 各对应 2 个文件）——按编号排序时这几对谁先谁后没有
强制约束，`scripts/regenerate_all_in_one.py` 会打印出这个列表；目前看这几对之间
互相没有依赖，但没有专门验证过。

**这个项目实际上没有用 Supabase CLI 的 migrations 机制**——`supabase/` 目录下
只有 `config.toml` 和 `functions/`，没有 `migrations/` 文件夹。历史上这里写过"方式
二：CLI 迁移"，但从来没有真的采用；实际部署方式是下面的方式一，或者用
`scripts/lib_supabase.ps1` 的 `Invoke-SbSql`（走 Supabase Management API，
`POST /v1/projects/{ref}/database/query`，不受 PostgREST 的 8 秒 `statement_timeout`
限制，参见 sql/90 文件头）直接执行文件内容。git 里的文件和线上数据库是否一致，
完全靠人工纪律维护，没有任何工具自动校验两者一致——**改了线上就一定要在同一次
里把对应的 `sql/NN_*.sql` 写好并提交**，这是唯一的保险。

### 在 Supabase 里执行

**方式一 —— SQL Editor 逐个粘贴执行（最简单，适合零散改动）：**

```text
Dashboard → SQL Editor → New query → 粘贴一个文件 → Run → 下一个
```

**方式二 —— 一把梭（适合从空库重建）：**

`sql/ALL_IN_ONE.sql` 是 `scripts/regenerate_all_in_one.py` 按编号顺序拼接全部
`sql/NN_*.sql` 生成的单文件快照，每次新增文件后都要重新跑这个脚本，否则又会
过期（这正是它上一版本的下场——停在 2026-08-28，缺了后面几十个文件）。**这个
文件没有针对空库跑过端到端验证**，只是把已知内容按顺序拼起来；真的要做灾难恢复
时，优先还是一个个跑编号文件，某个报错就照着报错修，而不是无脑信任这一个文件。

**方式三 —— Management API（这个项目实际使用的方式）：**

```powershell
. scripts\lib_supabase.ps1
$envMap = Get-SbEnv
$sql = Get-Content sql\NN_something.sql -Raw
Invoke-SbSql -SqlText $sql -EnvMap $envMap
```

### 全部重来

```sql
DROP SCHEMA public CASCADE;
CREATE SCHEMA public;
GRANT ALL ON SCHEMA public TO postgres, anon, authenticated, service_role;
```

---

## 灾难恢复：这个 git repo 到底能复现到什么程度

> **2026-11-24：Airtable 已经不用了**（listing-api v136 起不再读写 Airtable，`sql/180` 删掉了镜像表，密钥已删）。下面表里 Airtable 的几行、
> “重建 Airtable base 后最大的坑”和 `disaster_recovery.py` 里的 Airtable 阶段都是历史；重建只需要 Supabase 和 Cloudflare 那几行。

**数据本身不在恢复范围内**——`product_info_master` 等表的实际业务数据丢了就丢了，
由另一套 ERP 重新导入，不指望 git。以下说的是"结构和配置"能不能凭 git 复现。

| 东西 | 在 git 里吗 | 复现方式 |
|---|---|---|
| Supabase 表结构 / 函数 / RLS | ✅ `sql/*.sql` | 按上面"文件执行顺序"跑 |
| Edge Functions 代码 | ✅ `supabase/functions/` | `supabase functions deploy <name>` |
| 网页前端 | ✅ `web/` | `wrangler pages deploy web` |
| Supabase 项目本身的密钥/环境变量 | ❌ 不在 git（`.env` 被 gitignore，从没提交过，已核实） | 只能凭记忆/密码管理器重新配置到 Supabase 后台的 Edge Function Secrets |
| Airtable base 结构（表/字段/类型/单选项列表） | ✅ `airtable-backup/schema.json` | 人工按 JSON 内容在新 base 里重建——**Airtable 没有"从 JSON 建 base"的一键导入**，这个文件是重建时对照的清单，不是能直接喂给 Airtable 的安装包 |
| Prompt Manager 实际内容（每个平台的 System Prompt / User Template / Validation Rules / Scope） | ✅ `airtable-backup/prompt-manager.json` | 同上，人工把内容抄回新表 |
| Taxonomy / Fact / Attribute Fields 三张参考表 | ✅ `airtable-backup/*-fields.json` | 历史存档（Airtable 已不用，原来的 setup_18 推送脚本已删除） |
| Cloudflare Pages 项目本身（项目名、自定义域名绑定） | ❌ | `wrangler pages project create` 之后手动重新绑域名 |
| Supabase 里的配置：字段规则（field_prompt_rules）、品牌语气、选择规则、类目偏好、合规规则、prompt_ref 两张字段清单、ERP 翻译表（erp_field_map / erp_value_map / erp_category_map）、set_rollup_fields、pim_taxonomy、共用的 collection 提示词/extract 配置/app_settings，以及字段规则的每个已发布版本 | ✅ `airtable-backup/field-config.json` + `airtable-backup/field-prompt-versions.json` | `python scripts/export_config_backup.py --restore` 灌回去（按主键 upsert，不会发布、不会部署；已存在的版本不覆盖） |

**“update backup” 现在只备份 Supabase**（2026-11-19 起，Airtable 不再备份；上面几行
Airtable 的文件停在最后一次导出时的样子；`airtable-backup/prompt-rows.json` 是 2026-11-24
删除的旧 Prompt Manager 行的最后一份快照，只作历史存档，不再刷新）。改了配置之后跑：

```bash
python scripts/export_config_backup.py
python scripts/regenerate_all_in_one.py
```

然后把 `airtable-backup/field-config.json`、`airtable-backup/field-prompt-versions.json` 和
`sql/ALL_IN_ONE.sql` 的改动提交到 git。（`export_config_backup.py` 取代了已删除的
`export_prompt_rows.py`；Field Prompt Manager 里未发布的草稿不在备份范围内。）
这一步不会自动发生，跟 SQL 文件一样靠人工纪律。

**重建 Airtable base 后最大的坑**：新建的表/字段会拿到全新的 ID，跟代码里硬编码的
（`app22cYroH3sMU0e7`、`tblGj0WbHiRVzbIkl`、`fldR88m663I8SIvk6` 这种）完全对不上。
`airtable-backup/schema.json` 只告诉你"原来有什么"，重建之后要在
`supabase/functions/*/index.ts` 里全局搜一遍 `fld`/`tbl`/`app22cYroH3sMU0e7`，
把每一个都换成新 base 里对应的新 ID，再重新部署 Edge Functions。

### 一键式（更准确地说：一个脚本）全自动重建

上面这些人工步骤（Airtable 没有一键导入、改 ID、部署）`scripts/disaster_recovery.py`
帮你自动做了——它用 Airtable 的 Metadata API 照着 `schema.json` 把表和字段建出来
（这是"没有一键导入"这句话的例外：Airtable 本身的网页界面确实没有，但它的 API 支持
带完整字段定义地建表，脚本调的就是这个），把内容按 `airtable-backup/*.json` 灌回去，
自动建一个新 Supabase 项目、跑完全部 103 个 SQL 文件、把新旧 ID 的对照关系应用到
一份**临时拷贝**（不改动 `supabase/`/`web/` 本身，也不会提交任何东西）上，再从这份
拷贝部署 Edge Functions 和网页，最后建一个新的 Cloudflare Pages 项目。

```powershell
copy .env.recovery.example .env.recovery
# 编辑 .env.recovery，填好里面要求的每一项（脚本会告诉你具体还缺哪个、去哪拿）
python scripts\disaster_recovery.py --dry-run   # 先看一遍完整计划，不会真的调用任何 API
python scripts\disaster_recovery.py             # 真的执行，每个会花钱/建资源的步骤都会先问一遍确认
```

**这个脚本本身没有真的跑通过一次完整的端到端重建**（跑一次意味着真的建一个新
Supabase 项目和新 Airtable base，涉及真实花费，只能由你决定什么时候值得花这个成本
去验证）。已经验证过的：`--dry-run` 能完整走完全部 7 个阶段不报错，参数拼装和步骤
顺序是对的；没有验证过的：Supabase/Airtable/Cloudflare 三家的建资源接口，在真的调用
时返回的数据形状是不是跟脚本假设的完全一致。脚本对每个 API 调用都做了失败即报错
退出，不会静默吞掉问题。

**它明确覆盖不到的**（脚本运行结束会再打印一遍）：Airtable 的视图筛选条件（`schema.json`
里只有视图的名字和类型，没有筛选公式——Airtable 的 API 本身不往外暴露这个）、
自定义域名、Supabase Auth 的邮件模板等账号级设置、以及真实的业务数据。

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
