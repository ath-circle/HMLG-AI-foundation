# Context v4 — 通用 Marketplace 数据结构（定稿）

> 本文取代 v2 / v3 里所有「按某个平台的形状设计」的部分。
> Wayfair 只是**第一个实现目标**，不是设计依据。
> 4 个真实平台的模板在这里只用来做一件事：**归纳差异的维度**。

---

# 0. 设计原则

```text
通用性来自「用数据描述差异」，
而不是「用列描述差异」。
```

三条可执行的规则：

| 规则 | 反例（不要这样） | 正例（要这样） |
|---|---|---|
| **① 平台差异存成 records，不存成 columns** | `template_versions.field_id_row / requirement_row / display_name_row …` 五个列 | 一个 `row_roles JSONB` 描述「哪一行承载什么语义」 |
| **② 平台原文一律保留，归一化值另存** | `requirement BOOLEAN` | `requirement_raw TEXT`（原文）+ `requirement_level TEXT`（归一化） |
| **③ 任何枚举做成表，不做成 CHECK 或代码里的 switch** | `CHECK (transform_code IN ('PARSE_INCH', …))` | `transform_registry` 表 + 外键 |

**验收标准**：新增一个 marketplace，只需要 `INSERT`，不需要 `ALTER TABLE` / `CREATE TABLE`。
（唯一例外见 §6。）

---

# 1. 差异到底在哪里 —— 从 4 个平台归纳出的 10 个变化轴

这一节是整个设计的依据。每一轴都有 4 个平台的实际证据，不是假设。

## 轴 1 · 字段用什么标识

```text
Wayfair      第 1 行的机器码            core::supplierPartNumber
Overstock    没有机器码，只有显示名      Product Name / Supplier SKU
Home Depot   第 3 行的 GUID             0d96a759-6ab3-424c-9b73-3aec0d09d2f6
Amazon       未知（尚未拿到真模板）
```

→ **抽象**：`marketplace_fields.field_key` + `template_versions.key_strategy`
（`CODE_ROW` / `DISPLAY_NAME` / `GUID_ROW` / `COLUMN_POSITION`）

## 轴 2 · 表头有几行、每行什么含义

```text
Wayfair      7 行：机器码 / 分组 / 必填等级 / 显示名 / 帮助文本 / 数据类型 / 默认值   数据从第 8 行
             但子 sheet 只有 6 行                                              数据从第 7 行
Overstock    7 行：taxonomy / 图例 / — / JSON定义 / 分区名 / 作用域 / 显示名      数据从第 8 行
Home Depot   GUID 在第 3 行，显示名在第 10 行                                   数据从第 11 行
```

→ **抽象**：不写死行号，用 `row_roles JSONB`

```json
{ "1":"FIELD_KEY", "2":"GROUP", "3":"REQUIREMENT",
  "4":"DISPLAY_NAME", "5":"HELP", "6":"DATA_TYPE", "7":"DEFAULT" }
```

新平台来了只是填一份不同的 JSON。

## 轴 3 · 必填等级有几级、怎么叫

```text
Wayfair      4 级   Required / Recommended / Conditional / Additional
Overstock    3 级   Required / Optional / Conditionally Required
             另有一维：Editable / Not Applicable / Product Override
Home Depot   2 级   显示名带 * 前缀 = 必填
```

→ **抽象**：`requirement_raw`（存平台原文）+ `requirement_level`（归一化到
`MANDATORY / RECOMMENDED / CONDITIONAL / OPTIONAL`）。
**归一化的对照关系本身是数据**（走 `value_mappings`），不是代码里的 if-else。

## 轴 4 · 一个产品占几行、几个 sheet

```text
Wayfair      主 sheet 1 行 + 5 个子 sheet 各 N 行（Cartons / Images / Videos / Documents / Chemicals）
             子 sheet 靠 core::supplierPartNumber 连回主行
Overstock    单 sheet，但有 Type 列区分 Product 行 / Variation 行
Home Depot   单 sheet 1 行
未来          可能是 CSV、可能是 API JSON
```

→ **抽象**：`batch_output_rows` —— 一个 batch_item 产生 **N 条输出行**，
每条带 `(template_sheet, row_kind, row_index)`。
这一个概念同时覆盖了 Wayfair 的子 sheet 和 Overstock 的 Product/Variation。

## 轴 5 · 同一个字段在同一行重复出现

```text
Wayfair      featureDescription::genericFeatures  × 5
             media::imageValue                    × 5
             variantGrouping::variantGrouping     × 3
Overstock    图片列 Image1 … ImageN
```

→ **抽象**：`field_instance INT`（同一行内的第几个槽位），
与 `row_index`（第几行）是两个正交概念，不要混。

## 轴 6 · 受控词表放在哪

```text
Wayfair      独立可见 sheet "Valid Values"，一列一个字段，902 行
Overstock    veryHidden sheet "hs" + 命名区域 hidden2 … hidden6
Home Depot   veryHidden sheet "STEPLOV"
```

→ **抽象**：`marketplace_field_options` 表 + `template_sheets.sheet_role = REFERENCE`
描述从哪抽。抽取逻辑写在 parse profile 里。

## 轴 7 · 多值怎么表达

```text
Wayfair      分号分隔，且帮助文本里明说
             "choose one or more … using a semicolon (;) to separate each value"
Overstock    未见多值字段
Home Depot   未知
```

→ **抽象**：`is_multi_value BOOLEAN` + `value_delimiter TEXT`

## 轴 8 · 变体/分组怎么表达

```text
Wayfair      8 个字段：variantType / groupReferenceId /
             variantGrouping 1-3 / variantAttributeNameOnSite 1-3
Overstock    Type 列 = Product / Variation，加 Product/Variation 作用域列
```

→ 这**不是某一家特有的**，两家都有，只是表达方式不同。
→ **抽象**：canonical 层存事实（`variant_group_key` + 哪些 canonical 字段是变体维度），
marketplace 层各自用 mapping 把它翻译成自己的形状。

## 轴 9 · 校验规则藏在哪

```text
Wayfair      dataValidation textLength=32767 + 帮助文本里的散文
             "Must be less than 64 characters and must be a unique value"
Overstock    dataValidation 公式  AND(LEN($E8)<=4000, LEN($E8)>=128)
Home Depot   显示名里带括号  "Enter New Product Name (120)"
```

→ **抽象**：`validation_config JSONB`，三种来源都往里灌，冲突时取最严格的。

## 轴 10 · 输出格式

```text
Wayfair / Overstock   .xlsx
Home Depot            .xlsm（带宏）
未来                   CSV / API / XML 都有可能
```

→ **抽象**：`template_versions.output_format` + `parse_profile` / `emit_profile`

---

# 2. 我之前「太 Wayfair」的地方，改成什么

| v2/v3 里的写法 | 问题 | v4 改成 |
|---|---|---|
| `template_versions` 加 5 个行号列 | 照着 Wayfair 的 7 行表头设计 | 一个 `row_roles JSONB` |
| `requirement_level` 用 Wayfair 的四个名字 | Overstock 是 3 级、HD 是 2 级 | `requirement_raw` + 归一化 `requirement_level`，对照走 value_mappings |
| `marketplaces.sku_prefix` | 假设所有平台都是「前缀 + 型号」 | 删掉。SKU 生成是一条 `mapping_rule`（COMPUTED + TEXT_TEMPLATE） |
| `batch_field_values.row_index` | 把「多行」塞进字段表 | 独立出 `batch_output_rows` |
| `transform_code = WF_VARIANT_TYPE` | 平台专属转换函数会无限膨胀 | 通用原语 `RANK_IN_GROUP` + 配置 |
| `transform_code = OVSTK_DESCRIPTION_HTML` | 同上 | `TEXT_TEMPLATE` + `CONCAT_LIST` |
| `upc_code_primary` 列 + 独立映射表 | 两套机制表达同一件事 | 统一进 `product_identifiers`，`marketplace_id IS NULL` = 我们自己的 |
| `allowed_values JSONB` | 无法做外键校验，902 行塞 JSONB 也难维护 | `marketplace_field_options` 表，`value_mappings.target` 对它做外键 |

---

# 3. 通用转换原语 —— 把 transform 从代码变成配置

这是「新增平台不用写代码」的关键。**不要为每个平台写转换函数**，
定义一组正交的原语，靠 `transform_config JSONB` 组合。

```text
PASSTHROUGH        原样输出
CONSTANT           固定值                      {"value":"New"}
LOOKUP             查 value_mappings           {"fallback":"ISSUE"}
UNIT_CONVERT       单位换算                    {"from":"in","to":"cm"}
NUMBER_FORMAT      数字格式                    {"decimals":2,"round":"HALF_UP"}
TEXT_CASE          大小写                      {"mode":"TITLE"}
TEXT_TEMPLATE      模板拼接                    {"tpl":"{w}\"W x {d}\"D x {h}\"H"}
REGEX_EXTRACT      正则抽取                    {"pattern":"([\\d.]+)\\s*lbs?","group":1}
CONCAT_LIST        多值合并                    {"delimiter":"; ","max":5}
SPLIT_TO_SLOTS     一对多分槽（填 5 个 bullet）  {"slots":5,"overflow":"DROP"}
CONDITIONAL        条件分支                    {"if":{...},"then":{...},"else":{...}}
AGGREGATE_RELATION 沿关系聚合                  {"relation":"COMPONENT","op":"SUM","field":"quantity"}
COUNT_RELATION     数关系条数                  {"relation":"COMPONENT"}
RANK_IN_GROUP      组内排序取名                {"group_by":"variant_group_key","first":"Primary Variant","rest":"Non-Primary Variant","empty":"Not Variant"}
```

**验证**：前面几个平台专属需求全部能用原语表达

```text
Wayfair variantType
  → RANK_IN_GROUP {group_by:"variant_group_key", first:"Primary Variant", ...}

Wayfair groupReferenceId
  → TEXT_TEMPLATE {tpl:"{sku_prefix}{variant_group_key}"}

Wayfair 5 个 Feature Bullet
  → SPLIT_TO_SLOTS {slots:5} 作用在 AI 生成的 bullet 数组上

Overstock 的整段 HTML description
  → TEXT_TEMPLATE，其中 Highlights 部分用 CONCAT_LIST 把 Feature 1-10 包成 <li>

尺寸串 80"W x 35"D x 32"H
  → TEXT_TEMPLATE

Included Components / 总件数
  → AGGREGATE_RELATION / COUNT_RELATION
```

```sql
transform_registry
  transform_code TEXT PK
  description TEXT
  input_arity TEXT             -- ONE / MANY
  output_arity TEXT            -- ONE / MANY
  config_schema JSONB          -- 用来校验 transform_config 写得对不对
  active BOOLEAN
```

`mapping_rules.transform_code` 对它做外键 —— 写错字在配置阶段就报错，不用等跑批。

---

# 4. 最终表结构 · 31 张

## A · 源与存证（2）

```text
1  source_files          文件层：类型 / hash / 版本 / 状态 / parse_profile
2  source_records        行级：raw_payload + normalized_payload + block 信息
```

## B · 产品事实（6）—— 跨平台共享，一次归一化

```text
3  product_info_master   主档 + mbs_type + variant_group_key
                         + additional_product_info JSONB（可给 AI）
                         + internal_only_info JSONB（成本/供应商，隔离）
4  product_attributes    分类专属属性（EAV，带 provenance / confidence）
5  product_relations     组件 / 变体 / 套装关系
6  product_assets        图片与文档
7  product_identifiers   ★ marketplace_id IS NULL = 我们自己的；非空 = 该平台的
                         identifier_type: UPC / EAN / GTIN / ASIN / SKU / MPN / LISTING_ID
8  product_marketplaces  产品 × 平台的上架状态
```

## C · 内部字典（5）—— 跨平台共享

```text
 9  canonical_fields                内部字段词汇
10  attribute_label_aliases         自由文本 label → canonical field
11  category_crosswalk              各来源分类 → 内部分类（含别名）
12  category_attribute_rules        某内部分类应有哪些属性
13  canonical_field_source_priority 多源同字段的仲裁策略
```

## D · 平台定义（4）—— 每平台一套

```text
14  marketplaces                marketplace_code / parent_marketplace_id（账号变体）
15  marketplace_categories      平台分类 + taxonomy path + external_code
16  marketplace_fields          ★ 见下方详解
17  marketplace_field_options   受控词表的合法值（一个字段 N 行）
```

### `marketplace_fields` 详解（通用形态）

```sql
marketplace_fields
  id UUID PK
  marketplace_id UUID NOT NULL
  marketplace_category_id UUID NULL     -- NULL = 该平台通用字段

  field_key TEXT NOT NULL               -- 平台内稳定标识（机器码/GUID/显示名，见轴1）
  field_instance INT NOT NULL DEFAULT 1 -- 同一行内第几个槽位（见轴5）
  display_name TEXT
  field_group TEXT                      -- 平台自己的分组名（原文）

  data_type_raw TEXT                    -- 平台原文
  data_type TEXT                        -- 归一化：TEXT/NUMBER/INT/BOOL/ENUM/MULTI_ENUM/DATE/URL
  unit TEXT NULL

  requirement_raw TEXT                  -- 平台原文（见轴3）
  requirement_level TEXT                -- MANDATORY/RECOMMENDED/CONDITIONAL/OPTIONAL

  is_multi_value BOOLEAN DEFAULT false  -- 见轴7
  value_delimiter TEXT NULL

  validation_config JSONB               -- 见轴9：长度/范围/正则/唯一性
  default_value TEXT NULL
  help_text TEXT NULL

  active BOOLEAN DEFAULT true
  UNIQUE(marketplace_id, marketplace_category_id, field_key, field_instance)
```

> 注意这里**没有任何一列是为 Wayfair 准备的**。
> 每一列都对应 §1 里一条有 4 个平台证据的变化轴。

## E · 版本化规则（7）—— 每平台一套，用于生产后不可改

```text
18  mapping_sets              版本控制器 + parent 继承（通用 → 分类）
19  mapping_rules             来源 → 转换 → 目标 → 缺失处理
20  value_mappings            值级映射（我们的值 → 平台合法值）
21  prompt_versions           AI prompt + output_schema + qa_config
22  template_versions         ★ 见下方详解
23  template_sheets           一个模板的多 sheet 结构（见轴4）
24  selection_rules           选品规则
```

### `template_versions` 详解（通用形态）

```sql
template_versions
  id UUID PK
  template_code TEXT
  marketplace_id UUID NOT NULL
  marketplace_category_id UUID NULL
  version INT

  file_name TEXT
  storage_uri TEXT
  file_hash TEXT
  output_format TEXT              -- XLSX / XLSM / CSV / JSON / XML   （见轴10）

  key_strategy TEXT               -- CODE_ROW/DISPLAY_NAME/GUID_ROW/COLUMN_POSITION（轴1）
  row_roles JSONB                 -- {"1":"FIELD_KEY","3":"REQUIREMENT",...}（轴2）
  parse_profile TEXT              -- 解析实现的名字
  emit_profile TEXT               -- 导出实现的名字
  template_structure JSONB        -- 解析出来的完整结构快照

  status TEXT
  uploaded_by TEXT
  uploaded_at TIMESTAMPTZ
```

```sql
template_sheets
  id UUID PK
  template_version_id UUID FK
  sheet_name TEXT
  sheet_role TEXT       -- PRIMARY / CHILD_REPEATING / REFERENCE / IGNORE
  row_kind TEXT NULL    -- 同一 sheet 内多种行类型时用（Overstock 的 Product/Variation）
  cardinality TEXT      -- ONE_PER_ITEM / MANY_PER_ITEM
  link_field_key TEXT   -- 子行靠哪个字段连回主行
  header_row INT
  data_start_row INT    -- Wayfair 主 8 / 子 7，HD 11
  max_rows INT NULL
  sequence_no INT
```

## F · 转换（1）

```text
25  transform_registry    通用原语注册表（见 §3）
```

## G · 批次执行（4）

```text
26  batches               config_snapshot 锁版本 + assigned_to
27  batch_items           每个 model 的工作状态 + locked_by/locked_at
28  batch_output_rows     ★ 一个 item → N 条输出行（见轴4）
29  batch_field_values    每一行每一个字段的系统值/AI值/人工覆盖/最终值
```

### 为什么要 `batch_output_rows`

```sql
batch_output_rows
  id UUID PK
  batch_item_id UUID FK
  template_sheet_id UUID FK
  row_kind TEXT              -- PRIMARY / CARTON / IMAGE / DOCUMENT / VARIATION / ...
  row_index INT              -- 该 sheet 内该 item 的第几行
  status TEXT
  UNIQUE(batch_item_id, template_sheet_id, row_index)

batch_field_values
  + batch_output_row_id UUID FK    -- 挂在行上，不是挂在 item 上
  UNIQUE(batch_output_row_id, marketplace_field_id)
```

这样导出就是纯机械操作：

```text
按 template_sheets.sequence_no 遍历 sheet
  按 batch_output_rows.row_index 遍历行
    按 marketplace_fields.column_index 遍历列
      取 batch_field_values.export_text
→ 直接得到可以贴进 Excel 的二维数组
```

**不管平台是 1 个 sheet 还是 6 个 sheet，导出代码完全一样。**

## H · 日志审计（2）

```text
30  batch_issues              全阶段异常（只增，只改处理状态）
31  product_field_decisions   字段级 Keep/Use New 留痕
```

---

# 5. 验收测试：新增一个 Marketplace 要做什么

假设明年要接 Target。全流程如下：

```sql
-- ① 平台
INSERT INTO marketplaces (marketplace_code, marketplace_name) VALUES ('TGT','Target');

-- ② 上传模板 → 解析
INSERT INTO source_files (source_type, ...) VALUES ('MARKETPLACE_TEMPLATE', ...);
INSERT INTO template_versions (marketplace_id, key_strategy, row_roles, parse_profile, ...)
  VALUES (..., 'DISPLAY_NAME', '{"3":"DISPLAY_NAME","4":"DATA_TYPE"}', 'GENERIC_ROW_HEADER', ...);
INSERT INTO template_sheets (...);          -- 有几个 sheet 就几行

-- ③ 字段（解析器自动产生）
INSERT INTO marketplace_categories (...);
INSERT INTO marketplace_fields (...);       -- 100~200 行
INSERT INTO marketplace_field_options (...);-- 受控词表

-- ④ 规则
INSERT INTO mapping_sets (marketplace_id, mapping_code, version) VALUES (..., 'TGT_COMMON', 1);
INSERT INTO mapping_rules (...);
INSERT INTO value_mappings (...);
INSERT INTO prompt_versions (...);
INSERT INTO selection_rules (...);
```

```text
ALTER TABLE   0 次
CREATE TABLE  0 次
写代码         0 行（前提是没遇到新的转换需求，见 §6）
```

**这就是通用性的定义。** 如果哪一步需要改 schema，说明那个变化轴没抽象对，
回到 §1 补一条轴。

---

# 6. 唯一需要写代码的两个地方（诚实说明）

不要宣称「什么都不用写代码」，那是假的。真实情况是：

## 6.1 新的 parse profile（如果新平台的模板结构前所未见）

```text
已覆盖：GENERIC_ROW_HEADER   （行角色可配置的表头，Wayfair/Overstock/多数平台）
       GUID_ROW_HEADER      （Home Depot / Stibo STEP 这类）
       FLAT_CSV

需要写代码的情况：
       模板是嵌套 XML / 需要调平台 API 拉 schema / 一个 cell 里塞 JSON
```

估计每 3–4 个新平台会遇到 1 次。

## 6.2 新的转换原语（如果 §3 那 14 个不够用）

```text
需要写代码的情况：
       某平台要求一个我们从没做过的计算
       例：按体积重和实重取大者算运费等级

不需要写代码的情况：
       只是参数不同 → 改 transform_config 就行
```

§3 的 14 个原语是照着「4 个平台的全部已知需求」设计的，
估计能覆盖新平台 90% 以上的转换需求。

---

# 7. 落地顺序（通用优先，Wayfair 验证）

```text
第 1 步   建通用骨架
         A 源与存证(2) + C 内部字典(5) + F 转换(1) = 8 张
         ⇒ 完全不涉及任何平台，先建好

第 2 步   产品事实层
         B(6) + A.1~A.3 数据导入（Website Export → ERP → Product Info Sheets）
         ⇒ 到这里为止，一个 marketplace 的字都没提到

第 3 步   平台层骨架
         D(4) + E(7) + G(4) + H(2) = 17 张
         ⇒ 表建好但 records 为空

第 4 步   ★ 用 Wayfair 做第一个实例，验证骨架
         WFAIR → template_versions/sheets → marketplace_fields → mapping → value_mappings
         先只做一个 category（Accent Chair）竖着打通到导出
         ⇒ 验收：全程零 ALTER TABLE

第 5 步   Wayfair 铺开到其余 category
         ⇒ 验收：只是 INSERT，不需要碰 §4 以外的任何东西

第 6 步   ★ 接第二个平台（Overstock 或 HD）
         ⇒ 这是真正的通用性验收：
           如果需要改 schema，说明第 1~3 步的抽象漏了一条轴，回头补
```

> **第 6 步才是这套设计的考试。**
> 第 4 步做通不能说明什么——照着一个平台建表当然能跑通。
> 一定要在接第二个平台之前，把 §1 的 10 条轴都实现出来，
> 否则第二个平台一定会逼你改表。

---

# 8. 与 v2 / v3 的表数量对照

```text
v1  (context.md)      21 张
v2  (参考文件分析后)   26 张   +5
v3  (Wayfair 实测后)   29 张   +3
v4  (通用化)          31 张   +2

v4 相对 v3 的变化：
  + marketplace_field_options    从 allowed_values JSONB 拆出来，可做外键校验
  + batch_output_rows            把「一个产品多行输出」独立成概念
  − upc_code_primary（列）        合并进 product_identifiers
  − sku_prefix（列）              改成 mapping_rule
  − 5 个行号列                    改成 row_roles JSONB
```

31 张里：**8 张跨平台共享**（源 + 事实 + 字典 + 转换），
**17 张按平台隔离**（定义 + 规则 + 批次），**2 张日志**，
新增平台只动后面 17 张里的 records。
