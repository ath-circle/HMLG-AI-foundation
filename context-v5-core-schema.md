# Context v5 — 核心骨架定稿 · 24 张表

> 取代 v3 / v4 的表清单。设计目标改成：
> **用最少的表解决三个「多」的问题，并且新增平台只 INSERT。**

---

# 1. 先看清楚：三个问题是三个不同方向的「多」

```text
问题一   SKU 数量很多                    →  行的方向多
问题二   每个 marketplace 模板结构不同     →  结构的方向多
问题三   同平台不同 category 字段不同      →  组合的方向多
```

三个方向需要三个**不同**的机制，混在一起就会乱：

| 方向 | 错误做法 | 正确机制 |
|---|---|---|
| 行的方向 | 给主表加几百个可空列 | **EAV**：不加列，只加行 |
| 结构的方向 | 每个平台写一套导出代码 | **模板镜像 + profile**：不加表，只加 records |
| 组合的方向 | 每个 category 复制一整套规则 | **mapping 继承**：只写差异 |

---

# 2. 让三个方向不互相干扰的那条规则

```text
产品事实层的规模（SKU 数量）
        ⊥
平台规则层的规模（平台 × 分类）

两者靠 canonical 层解耦，互不相乘。
```

验算：

```text
新增 10,000 个 SKU
  → 只增加 B 组（产品事实）的行
  → D / E 组（平台定义 + 规则）一行都不变

新增一个 marketplace（含 20 个 category）
  → 只增加 D / E 组的行
  → B 组（产品事实）一行都不变

新增一个 category
  → 只增加 D / E 组的行
```

**乘法只发生在一个地方**：`batch_field_values`（SKU × 字段）。
而它是**临时性的、可归档的**——见 §5.4。

> 这条规则就是整个骨架能同时扛住三个「多」的原因。
> 任何让 B 组和 D/E 组产生依赖的设计都会破坏它。

---

# 3. 「产品事实」要改什么 —— 几乎不用改

## 3.1 SKU 多 ≠ 结构要改

```text
现状              4,938 个产品
每产品属性数       15 – 25
product_attributes 行数   约 75,000 – 125,000

涨到 50,000 SKU   约 750,000 – 1,250,000 行
```

Postgres 处理百万行 EAV 是常规负载。**结构不用动，加三个索引即可**：

```sql
CREATE INDEX ON product_attributes(product_id);
CREATE INDEX ON product_attributes(canonical_field_id, value_number)
  WHERE value_number IS NOT NULL;
CREATE INDEX ON product_attributes(canonical_field_id, value_text)
  WHERE value_text IS NOT NULL;
```

### 为什么坚持 EAV 而不是 JSONB

| | EAV | JSONB 大字段 |
|---|---|---|
| 加新属性 | 加行 | 加 key |
| 字段级来源 / 置信度 / 审核状态 | 天然支持 | 要嵌套一层，笨重 |
| **多人同时改同一产品的不同字段** | 行锁，互不干扰 | 读-改-写整块，**会互相覆盖** |
| 引用完整性 | 外键到 canonical_fields | 无，字段名打错不报错 |
| 「找出所有 seat_depth > 20」 | 索引直接查 | 要 GIN + 展开 |

第三行是决定性的：**几个员工同时审核时，JSONB 会丢数据。**

### 我上一版的过度设计：`product_attributes_flat`

砍掉。百万行加索引根本不慢，现在做缓存是提前优化。
真慢了再加也不迟——它是纯加法，零迁移风险。

## 3.2 唯一要加的：`product_identifiers`

因为 UPC 本来就是「每个平台一个」：

```text
ERP 原始数据
UPC_Code      194840365716 / 194840390022 / 194840390619 / ...
UPC Code Type HMLG         / OVSTK        / AMZLEX        / ...
```

```sql
product_identifiers
  product_id UUID FK
  marketplace_id UUID NULL       -- NULL = 我们自己的（HMLG）
  identifier_type TEXT           -- UPC / EAN / GTIN / ASIN / SKU / MPN / LISTING_ID
  identifier_value TEXT
  source_record_id UUID NULL
  active BOOLEAN
  UNIQUE(product_id, marketplace_id, identifier_type)
```

不用 JSONB 的理由很实际：**平台要求 UPC 全局唯一**，
要能反查「这个 UPC 是哪个产品的」，JSONB 做这件事很别扭。

## 3.3 产品事实层最终 6 张（相对 context.md 只 +1）

```text
product_info_master     主档 + mbs_type + variant_group_key
                        + additional_product_info（可给 AI）
                        + internal_only_info（成本/供应商，隔离）
product_attributes      EAV，分类专属属性
product_relations       组件 / 变体 / 套装
product_assets          图片与文档
product_identifiers     ★ 新增：多平台 UPC / SKU / ASIN
product_marketplaces    产品 × 平台的上架状态
```

---

# 4. 「版本化规则」要改什么 —— 两处，都是关键

## 4.1 改动一：`marketplace_fields` 改成「模板的镜像」

这是本次最重要的想法转变。

### 之前的想法（错的）

```text
marketplace_fields = 平台的「字段字典」，跨模板版本稳定
  → 于是要处理：61 个通用字段怎么不重复？
  → 于是加了 category_id NULL 表示通用
  → 于是模板换版时列位置变了，字段表要怎么改？
```

### 现在的想法（对的）

```text
marketplace_fields = 某个 template_version 的「每一列的忠实镜像」
  → 一个 template_version 有 134 列，就存 134 行
  → 6 个 category 的模板各存一份，通用的 61 个字段重复 6 次
  → 重复 366 行？无所谓，它本来就真的出现在 6 个文件里
```

**关键分工**：

```text
字段定义层（marketplace_fields）   忠实反映文件，允许重复
规则层（mapping_sets/rules）       在这里做 common → category 继承，避免重复劳动
两层的连接               mapping_rules.target_field_key (TEXT)
```

这样解决了三个原本纠缠的问题：

```text
✓ 模板换版：新版 = 新的 template_version + 新的一批 marketplace_fields
            老版原样保留，跑过的批次照样能复现

✓ 列位置变动：column_index 就在 marketplace_fields 上，跟着版本走

✓ mapping 不受影响：规则指向 field_key（文本），不指向行 id
            换版之后规则原样有效，只有新增字段需要补规则
```

```sql
marketplace_fields
  id UUID PK
  template_version_id UUID FK NOT NULL   -- ★ 归属某个模板版本
  marketplace_id UUID NOT NULL
  marketplace_category_id UUID NULL

  sheet_name TEXT NOT NULL               -- 哪个 sheet
  column_index INT NOT NULL              -- 第几列
  field_key TEXT NOT NULL                -- 平台内稳定标识（机器码/GUID/显示名）
  field_instance INT NOT NULL DEFAULT 1  -- 同一行内第几个槽位（Feature Bullet 1-5）

  display_name TEXT
  field_group TEXT

  data_type_raw TEXT                     -- 平台原文
  data_type TEXT                         -- TEXT/NUMBER/INT/BOOL/ENUM/MULTI_ENUM/DATE/URL
  unit TEXT NULL

  requirement_raw TEXT                   -- 平台原文（4级/3级/2级都原样存）
  requirement_level TEXT                 -- MANDATORY/RECOMMENDED/CONDITIONAL/OPTIONAL

  is_multi_value BOOLEAN DEFAULT false
  value_delimiter TEXT NULL

  allowed_values JSONB                   -- 受控词表，直接从模板抽
  validation_config JSONB                -- 长度/范围/正则/唯一
  default_value TEXT NULL
  help_text TEXT NULL

  UNIQUE(template_version_id, sheet_name, column_index)
```

> 注意 `allowed_values` 用 JSONB 不用独立表。
> 它和字段是 1:1，从模板解析出来就是一个数组，
> 独立成表只是为了外键校验——那件事在**配置阶段跑一次校验查询**就够了。

## 4.2 改动二：新增 `value_mappings`（值级映射）

这是**不加不行**的一张表。实测：

```text
Wayfair Accent Chair 134 个字段中
  Select                39
  多选（分号分隔）       ~30
  ────────────────────────
  受控词表字段          69   ≈ 52%
```

每一个都需要「我们的写法 → 平台合法写法」的对照：

```text
arm_style      "TRACK ARMS"    →  Wayfair Arm Type      "Track Arms"
leg_material   "RUBBER WOOD"   →  Wayfair Wood Species  "Rubberwood"
cleaning_code  "S"             →  Wayfair Care          "Professional / Dry Clean Only"
country        "VN-Vietnam"    →  Wayfair Country       "Vietnam"
```

```sql
value_mappings
  id UUID PK
  mapping_set_id UUID FK          -- 挂在 mapping_set 上，跟着一起版本化 + 继承
  canonical_field_id UUID NULL
  target_field_key TEXT NULL      -- 平台字段（文本，跨模板版本稳定）
  match_type TEXT                 -- EXACT / NORMALIZED / CONTAINS / REGEX / RANGE / FALLBACK
  source_value TEXT
  target_value TEXT
  priority INT
  active BOOLEAN
```

**铁律**（写进执行逻辑，不靠自觉）：

```text
查不到映射 → batch_issues(VALUE_UNMAPPED, BLOCKING) → 人工补一行 → 重跑该字段
绝不允许：查不到 → 让 AI 从 allowed_values 里挑一个
```

好消息：`allowed_values` 已经能从模板自动抽出来，
所以人工做的是**选择题不是填空题**，而且填一次长期复用。

## 4.3 模板的多 sheet 结构：放 JSONB，不建表

```sql
template_versions
  ...
  output_format TEXT              -- XLSX / XLSM / CSV / JSON
  key_strategy TEXT               -- CODE_ROW / DISPLAY_NAME / GUID_ROW / COLUMN_POSITION
  row_roles JSONB                 -- {"1":"FIELD_KEY","3":"REQUIREMENT","4":"DISPLAY_NAME",...}
  sheets JSONB                    -- ★ 见下
  parse_profile TEXT
  emit_profile TEXT
```

```json
"sheets": [
  {"name":"54 - Accent Chairs","role":"PRIMARY","cardinality":"ONE_PER_ITEM",
   "header_row":4,"data_start_row":8,"seq":1},
  {"name":"Additional Cartons","role":"CHILD","cardinality":"MANY_PER_ITEM",
   "link_field_key":"core::supplierPartNumber","header_row":4,"data_start_row":7,"seq":2},
  {"name":"Additional Images","role":"CHILD","cardinality":"MANY_PER_ITEM",
   "link_field_key":"core::supplierPartNumber","data_start_row":7,"max_rows":20,"seq":3},
  {"name":"Valid Values","role":"REFERENCE","seq":90},
  {"name":"Instructions","role":"IGNORE","seq":99}
]
```

**为什么不建 `template_sheets` 表**：一个模板 1–8 个 sheet，
永远整块读整块写，从不单独查询，也不被别的表外键引用。
这正是 JSONB 该用的场合。

## 4.4 我上一版砍掉的三张表

| 砍掉 | 理由 |
|---|---|
| `template_sheets` | 见上，JSONB 更合适 |
| `marketplace_field_options` | 和字段 1:1，JSONB 够用；外键校验改成配置阶段跑一次查询 |
| `batch_output_rows` | 「一个产品占几行」写成 `batch_field_values` 的三个列即可，不需要独立实体 |
| `transform_registry` | 转换原语只有十几个，且新增一个**本来就要写代码**，做成表毫无收益 → 用 CHECK 约束 |

`batch_field_values` 的三个坐标列：

```sql
batch_field_values
  + sheet_key TEXT NOT NULL DEFAULT ''   -- 写进哪个 sheet
  + row_index INT NOT NULL DEFAULT 0     -- 该 sheet 内该 item 的第几行
  + field_instance INT NOT NULL DEFAULT 1
  UNIQUE(batch_item_id, sheet_key, row_index, marketplace_field_id)
```

导出就是一句 ORDER BY：

```sql
ORDER BY sheet_seq, row_index, column_index
```

**不管平台是 1 个 sheet 还是 6 个 sheet，导出代码完全一样。**

## 4.5 转换用通用原语，不写平台专属函数

```text
PASSTHROUGH   CONSTANT   LOOKUP        UNIT_CONVERT   NUMBER_FORMAT
TEXT_CASE     TEXT_TEMPLATE           REGEX_EXTRACT  CONCAT_LIST
SPLIT_TO_SLOTS            CONDITIONAL  AGGREGATE_RELATION
COUNT_RELATION            RANK_IN_GROUP
```

验证（原本以为要写平台专属函数的需求，全部能用原语表达）：

```text
Wayfair variantType         → RANK_IN_GROUP {group_by:"variant_group_key", first:"Primary Variant"}
Wayfair groupReferenceId    → TEXT_TEMPLATE {tpl:"{sku_prefix}{variant_group_key}"}
Wayfair 5 个 Feature Bullet → SPLIT_TO_SLOTS {slots:5}
Overstock 整段 HTML 描述     → TEXT_TEMPLATE + CONCAT_LIST
尺寸串 80"W x 35"D x 32"H   → TEXT_TEMPLATE
Included Components / 件数  → AGGREGATE_RELATION / COUNT_RELATION
平台 SKU（194S / 20S 前缀） → TEXT_TEMPLATE（不是 marketplaces 上的列！）
```

`mapping_rules.transform_code` 加一个 CHECK 约束就够了。

---

# 5. 最终 24 张表

## A · 源与存证（2）

```text
 1  source_files       文件层：类型 / hash / 版本 / 状态 / parse_profile
 2  source_records     行级：raw + normalized payload + block 信息 + review_status
```

## B · 产品事实（6）· 跨平台共享

```text
 3  product_info_master
 4  product_attributes      EAV
 5  product_relations
 6  product_assets
 7  product_identifiers     ★ 新增
 8  product_marketplaces
```

## C · 内部字典（3）· 跨平台共享

```text
 9  canonical_fields          + source_priority TEXT[]  ← 多源仲裁折进来，不单独建表
                              + conflict_policy / tolerance
10  attribute_label_aliases   ★ 新增：168 个自由文本 label → canonical field
11  category_crosswalk        ★ 新增：4 套 taxonomy 对齐 + 别名
```

## D · 平台定义（3）· 每平台一套

```text
12  marketplaces              + parent_marketplace_id（Wayfair_LA 这类账号变体）
13  marketplace_categories
14  marketplace_fields        ★ 改：某个 template_version 的每一列的镜像
```

## E · 版本化规则（6）· 每平台一套，用于生产后不可改

```text
15  template_versions   + sheets JSONB + row_roles JSONB + parse/emit_profile
16  mapping_sets        + parent_mapping_set_id（common → category 继承）
17  mapping_rules       + target_field_key TEXT（不指向行 id）
18  value_mappings      ★ 新增
19  prompt_versions
20  selection_rules
```

## F · 批次执行（3）

```text
21  batches             + config_snapshot + assigned_to
22  batch_items         + locked_by / locked_at
23  batch_field_values  + sheet_key / row_index / field_instance
```

## G · 日志（1）

```text
24  batch_issues
```

## 相对 context.md v1 的净变化

```text
context.md v1                          21 张
  − category_attribute_rules            −1   （见 §6，推迟）
  − product_field_decisions              0   （从未建，v2 提议过，现放弃）
  + attribute_label_aliases             +1
  + category_crosswalk                  +1
  + product_identifiers                 +1
  + value_mappings                      +1
────────────────────────────────────────────
                                       24 张
```

**只净增 3 张**，且每一张都对应一个有实测数据支撑的具体问题。

---

# 6. 推迟不建的（不是不要，是现在不需要）

```text
category_attribute_rules
  原意：定义某内部分类「应该有」哪些属性
  为什么推迟：Workflow 1 真正要回答的是
             「目标平台目标分类的 MANDATORY 字段能不能填满」
             这可以从 marketplace_fields + mapping_rules 直接算出来，更准
  什么时候需要：当你要在选平台之前就知道数据缺口、
             或者要驱动「该向供应商索取哪些资料」时

product_attributes_flat
  纯性能优化。真慢了再加，零迁移风险。

marketplace_field_options / template_sheets / batch_output_rows / transform_registry
  见 §4.4，都被折进 JSONB 或列了。
```

---

# 7. 三个问题的最终验算

## 问题一 · SKU 数量很多

```text
product_info_master      1 行 / SKU          50,000 SKU → 5 万行
product_attributes       15-25 行 / SKU      → 75 万 – 125 万行
product_identifiers      1-5 行 / SKU        → 5 万 – 25 万行
product_assets           0-61 行 / SKU       → 最多 300 万行

全部是「加行不加列」，加索引即可。
marketplace_fields / mapping_rules / value_mappings 与 SKU 数量完全无关。
```

## 问题二 · 每个 marketplace 模板结构不同

```text
表头 7 行 / 表头 10 行 / GUID 在第 3 行   →  row_roles JSONB
1 个 sheet / 6 个 sheet                  →  sheets JSONB
xlsx / xlsm / 未来 CSV                   →  output_format + emit_profile
字段用机器码 / 显示名 / GUID 标识          →  key_strategy
必填 4 级 / 3 级 / 2 级                   →  requirement_raw + 归一化

新增平台 = INSERT template_versions + INSERT marketplace_fields
         0 次 ALTER TABLE
```

## 问题三 · 同平台不同 category 字段不同

```text
实测：Wayfair 6 个 category 模板
      115 – 167 列，61 个共有，任意两个重合度 24–35%

字段定义   每个 category 的模板各存一份 marketplace_fields（允许重复，它是文件镜像）
避免重复   在 mapping 层：WF_COMMON v1 (61 条) ← 各 category mapping_set 继承
值映射     挂在 mapping_set 上，跟着一起继承

新增一个 category = INSERT 一个 template_version + 一批 marketplace_fields
                  + 一个继承 WF_COMMON 的 mapping_set + 差异规则
                  0 次 ALTER TABLE
```

## 会无限增长的只有一张表

```text
batch_field_values
  200 items × 140 fields    = 28,000 行 / 批次
  每周 2 批 × 52 周          ≈ 290 万行 / 年

处理办法（不是结构问题）：
  ① 按 batch_id 分区，或
  ② 批次完成 6 个月后归档到 batch_field_values_archive，或
  ③ 只保留 final_value + 关键 provenance，丢弃中间值

现在什么都不用做，一年之后再看。
```

---

# 8. 落地顺序

```text
第 1 步   A(2) + C(3) = 5 张
         源存证 + 内部字典
         ⇒ 完全不涉及任何平台

第 2 步   B(6) = 6 张
         产品事实 + Website Export / ERP / Product Info Sheets 三轮导入
         ⇒ 到这里为止一个 marketplace 都没提

第 3 步   D(3) + E(6) + F(3) + G(1) = 13 张
         表建好，records 为空

第 4 步   Wayfair × Accent Chair 竖着打通
         template_versions → marketplace_fields(134 行) → mapping_sets(WF_COMMON + WF_ACCENT_CHAIR)
         → value_mappings → prompt_versions → 导出 6 个 sheet
         ⇒ 验收：一个真实产品能完整生成 134 列，零 VALUE_UNMAPPED

第 5 步   Wayfair 其余 category
         ⇒ 验收：纯 INSERT

第 6 步   ★ 第二个平台
         ⇒ 真正的考试：如果需要 ALTER TABLE，说明某条变化轴漏了
```

---

# 9. 新增一个 Marketplace 到底要做什么

24 张表里，**只有 9 张需要 INSERT，其余 15 张一行都不动**。

## 9.1 完全不动的 15 张

```text
source_files / source_records              源存证，与平台无关
product_info_master / product_attributes   产品事实，与平台无关
product_relations / product_assets
canonical_fields / attribute_label_aliases 内部字典，与平台无关
category_crosswalk
batches / batch_items / batch_field_values 跑批时才产生数据
batch_issues
product_identifiers                        上架后才写入
product_marketplaces                       上架后才写入
```

> 这 15 张不动，正是 §2 那条解耦规则的直接结果。

## 9.2 需要 INSERT 的 9 张，按「谁来填」分三类

### 🟢 自动生成 —— 解析器产出，零人工

```text
marketplace_fields        100–200 行 / 模板
                          解析模板文件直接产出：字段码 / 列位置 / 类型 /
                          必填等级 / 合法值 / 长度限制
                          ⇒ 工作量 0
```

### 🟡 登记类 —— 手工但很快

```text
marketplaces              1 行                        约 1 分钟
marketplace_categories    每个要上架的分类 1 行         每个约 1 分钟
mapping_sets              1 个 common + 每分类 1 个     几分钟

template_versions         每个分类模板 1 行
                          ⚠ 首次需要人工打开文件，判断：
                            表头有几行、每行什么含义（row_roles）
                            字段用什么标识（key_strategy）
                            有几个 sheet、各自数据从第几行开始（sheets）
                          ⇒ 第一个模板约 1–2 小时，之后同平台每个约 5 分钟
```

### 🔴 真正的工作量 —— 人工判断，无法自动

```text
mapping_rules             每个字段的值从哪来、怎么转换
                          首个分类约 90 条（134 个字段里，Additional 15 个可先跳过，
                          Conditional 25 个多数是 N/A）
                          ⇒ 约 1–2 天

value_mappings            ★ 最容易被低估的一块
                          Wayfair Accent Chair 有 69 个受控词表字段（52%），
                          每个要把我们的写法连到平台合法值
                          首个分类约 200–1000 行
                          ⇒ 约 1–2 天（是选择题不是填空题，合法值已经自动抽好）

prompt_versions           每个 AI 字段 1 条 + 调试
                          Wayfair 有 7 个 AI 字段
                          ⇒ 约半天

selection_rules           该平台自己的选品规则（约 47 条）
                          ⇒ 约半天，主要是业务判断不是技术活
```

## 9.3 成本曲线：第一个贵，后面很便宜

```text
新平台的第 1 个 category      约 1 周
  ├ 61 个通用字段的 mapping_rules  ← 一次性，整个平台复用
  ├ 该分类专属字段的 mapping_rules
  └ value_mappings 的主体          ← 面料/颜色/材质这些跨分类复用

同平台第 2 个 category        约 半天
  ├ 通用规则继承，不用重写
  ├ 只写该分类多出来的 30–90 条规则
  └ value_mappings 大部分命中已有的

同平台第 10 个 category       约 1–2 小时
```

实测支撑：Wayfair 6 个模板 115–167 列，**61 个是全部共有的**，
任意两个分类重合度 24–35%。所以第二个分类真正要新写的只有那 54–106 条。

## 9.4 三种会打破「只 INSERT」承诺的情况（诚实交代）

```text
① 模板不是「行列表格」
   例：平台给的是 XML schema、或者要调 API 拉字段定义
   ⇒ 需要写一个新的 parse_profile（代码）
   ⇒ 估计每 3–4 个新平台遇到 1 次

② 需要一个从没做过的计算
   例：按体积重和实重取大者算运费等级
   ⇒ 需要加一个转换原语（代码）
   ⇒ 现有 14 个原语覆盖了 4 个平台的全部已知需求

③ ★ 平台要一个我们从来没采集过的产品事实
   例：某平台要「阻燃等级」，而我们所有源文件里都没有
   ⇒ 不是 schema 问题，是数据问题：
      INSERT canonical_fields
      INSERT attribute_label_aliases
      回头重新解析源文件，或者去向工厂索取
   ⇒ 这是唯一会「往回波及」的情况，但它波及的是数据不是表结构
```

第 ③ 种最值得提前防：接新平台时先做一次
**「该平台 MANDATORY 字段 → 我们有没有对应 canonical 字段」**的差集查询，
把数据缺口在写 mapping 之前就暴露出来。

## 9.5 一句话总结

```text
新增 marketplace
= 1 张登记
+ 1 张自动生成
+ 4 张人工映射（mapping_rules / value_mappings / prompt_versions / selection_rules）
+ 3 张辅助（categories / mapping_sets / template_versions）

0 次 ALTER TABLE
0 次 CREATE TABLE
```

---

# 10. `mapping_rules` 长什么样 —— 一条规则 = 一个平台字段的完整来历

```text
一条 mapping_rule 回答四个问题：

  写到哪？    target_field_key + instance + sheet
  数据从哪来？ source_type + source_refs
  怎么变？    transform_code + transform_config
  没有怎么办？ on_missing + fallback_config
```

```sql
mapping_rules
  id UUID PK
  mapping_set_id UUID FK NOT NULL

  -- ① 写到哪
  target_field_key TEXT NOT NULL        -- 'core::productName'
  target_field_instance INT DEFAULT 1   -- Feature Bullet 1–5 用这个区分
  target_sheet TEXT DEFAULT 'PRIMARY'   -- 'PRIMARY' 或 'Additional Images'

  -- ② 数据从哪来
  source_type TEXT NOT NULL             -- 见下方六种
  source_refs JSONB                     -- ['gross_weight'] / ['description','collection_name',...]

  -- ③ 怎么变
  transform_code TEXT                   -- 通用原语
  transform_config JSONB

  -- ④ AI 专用
  prompt_version_id UUID NULL           -- source_type='GENERATED' 时必填
  output_path TEXT NULL                 -- 从 LLM 返回的 JSON 里取哪一块

  -- ⑤ 多行展开（一个产品 → N 行）
  expand_config JSONB NULL

  -- ⑥ 兜底
  on_missing TEXT                       -- ERROR / BLANK / DEFAULT / REVIEW
  fallback_config JSONB
  apply_condition JSONB

  sequence_no INT
  active BOOLEAN
```

## 六种 `source_type`

```text
MASTER       product_info_master 的列
CANONICAL    product_attributes 的 canonical 字段
STATIC       固定值
COMPUTED     多个来源经过计算
RELATION     沿 product_relations 聚合（组件件数、组件 UPC）
GENERATED    ★ 调 LLM 生成
```

---

## 例 A · 直接搬（你说的最简单情况）

```text
canonical.gross_weight  →  Wayfair  shippingAndFulfillment::productWeight
```

```json
{ "target_field_key": "shippingAndFulfillment::productWeight",
  "source_type": "MASTER",
  "source_refs": ["gross_weight"],
  "transform_code": "PASSTHROUGH",
  "on_missing": "ERROR" }
```

## 例 B · 乘一个系数（你说的「field A 乘以 x 放到 field B」）

```text
canonical.unit_price × 2.5  →  Wayfair  price::manufacturerSuggestedRetailPrice
```

```json
{ "target_field_key": "price::manufacturerSuggestedRetailPrice",
  "source_type": "MASTER",
  "source_refs": ["unit_price"],
  "transform_code": "ARITHMETIC",
  "transform_config": { "op": "MULTIPLY", "factor": 2.5, "decimals": 0, "round": "HALF_UP" },
  "on_missing": "ERROR" }
```

> ⚠️ **这暴露了我 §4.5 原语表的一个遗漏**：只有 `UNIT_CONVERT`（单位换算）
> 没有 `ARITHMETIC`（业务系数）。两者不是一回事——
> 单位换算的系数是物理常量，业务系数会随定价策略改变，必须能单独版本化。
> **补进原语表，共 15 个。**

## 例 C · 查受控词表（52% 的字段走这条）

```text
canonical.fabric_type "Velvet"  →  Wayfair  Upholstery Material "Velvet"
canonical.arm_style "TRACK ARMS" →  Wayfair  Arm Type "Track Arms"
```

```json
{ "target_field_key": "attributes::upholsteryMaterial",
  "source_type": "CANONICAL",
  "source_refs": ["fabric_type"],
  "transform_code": "LOOKUP",
  "transform_config": { "on_miss": "ISSUE" },
  "on_missing": "REVIEW" }
```

`LOOKUP` 去查 `value_mappings`；查不到就写 `batch_issues(VALUE_UNMAPPED)`，
**绝不让 AI 从 allowed_values 里挑一个**。

## 例 D · 多个字段拼成一个

```text
width + depth + height  →  "30.5\"W x 31.5\"D x 33.5\"H"
```

```json
{ "target_field_key": "attributes::overallDimension",
  "source_type": "COMPUTED",
  "source_refs": ["width", "depth", "height"],
  "transform_code": "TEXT_TEMPLATE",
  "transform_config": { "tpl": "{width}\"W x {depth}\"D x {height}\"H" } }
```

## 例 E · AI 生成（你说的第二种情况）

```text
info 的 C & D & …  →  prompt(平台+分类)  →  LLM  →  Wayfair 的 F
```

```json
{ "target_field_key": "featureDescription::romanceCopy",
  "source_type": "GENERATED",
  "source_refs": ["description","long_description","collection_name",
                  "fabric_type","fabric_color","feature_1","feature_2","feature_3",
                  "seat_width","seat_depth","seat_height","weight_capacity"],
  "prompt_version_id": "<WF_ROMANCE_COPY v1>",
  "output_path": "$.romance_copy",
  "on_missing": "REVIEW" }
```

`source_refs` 有双重作用，两个都很关键：

```text
① 它就是 prompt 的输入白名单
   —— LLM 只看得到这 12 个字段，看不到成本、供应商、工厂报价
② 它被原样存进 batch_field_values.source_facts
   —— 以后能复现「当时是拿什么数据生成的」
```

### 5 个 Feature Bullet：**同一个 prompt，5 条规则，只调一次 API**

```json
{ "target_field_key":"featureDescription::genericFeatures", "target_field_instance":1,
  "source_type":"GENERATED", "prompt_version_id":"<WF_BULLETS v1>", "output_path":"$.bullets[0]" }
{ "target_field_key":"featureDescription::genericFeatures", "target_field_instance":2,
  "source_type":"GENERATED", "prompt_version_id":"<WF_BULLETS v1>", "output_path":"$.bullets[1]" }
...
```

**执行器规则**：同一个 `(batch_item, prompt_version_id)` 只调一次 LLM，
结果缓存，各条规则按自己的 `output_path` 取自己那一块。

```text
Wayfair 7 个 AI 字段
  如果一条规则一次调用   → 7 次 API / 产品 × 200 产品 = 1,400 次
  按上面的规则          → 2 次 API / 产品（标题一次、文案+bullets 一次）= 400 次
```

## 例 F · 沿关系聚合（AI 不参与）

```text
product_relations  →  Wayfair  Number of Pieces
```

```json
{ "target_field_key": "attributes::numberOfPiecesIncluded",
  "source_type": "RELATION",
  "source_refs": ["COMPONENT"],
  "transform_code": "AGGREGATE_RELATION",
  "transform_config": { "op": "SUM", "field": "quantity" } }
```

## 例 G · 一个产品展开成多行（子 sheet）

```text
product_assets 的 8 张图  →  Additional Images 的 8 行
```

```json
{ "target_sheet": "Additional Images",
  "target_field_key": "media::imageValue",
  "source_type": "COMPUTED",
  "source_refs": ["product_assets"],
  "transform_code": "PASSTHROUGH",
  "expand_config": { "filter": {"asset_type":"PRODUCT"},
                     "order_by": "sequence_no", "max": 20 } }
```

`expand_config` 存在时，这条规则产出 **N 个 `batch_field_values` 行**，
`row_index` = 0,1,2…。子 sheet 的连接字段（supplierPartNumber）
由另一条规则在每一行重复写入。

---

## 执行流程

```text
batch_item（一个 model × 目标平台 × 目标分类）
    ↓
Effective Mapping = mapping_set(该分类) 继承 mapping_set(该平台 common)
    ↓  按 sequence_no 遍历
每条 rule
    ├ 解析 source_refs → 取值
    ├ GENERATED 的先按 prompt_version 分组批量调 LLM（去重）
    ├ 跑 transform
    ├ LOOKUP 类去查 value_mappings，查不到 → batch_issues
    └ 写入 batch_field_values（system_value + source_facts）
    ↓
人工审核 → override_value → final_value
    ↓
按 (sheet, row_index, column_index) 排序导出
```

**一条 rule ↔ 一个 `batch_field_values` 行**（`expand_config` 的除外，一对多）。
所以「这个格子里的值为什么是这个」永远可以顺着
`batch_field_values.mapping_rule_id` 一路查回去。

---

# 11. 三个变更场景的验算

结论先写：**三个场景全部 0 次 DDL**，但第 2、3 个各有一个前提要在激活前校验。

## 11.1 场景一 · 新增一个 marketplace（新一批分类模板 + 新字段）

```text
① INSERT marketplaces                       1 行
② INSERT source_files                       上传模板文件
③ INSERT template_versions                  每个分类模板 1 行
                                            （首次要人工判断 row_roles / sheets / key_strategy）
④ 解析器自动 INSERT
     marketplace_categories                 每个分类 1 行
     marketplace_fields                     100–200 行 / 模板  ← 全自动
⑤ INSERT mapping_sets                       1 个 common + 每分类 1 个
⑥ INSERT mapping_rules                      首个分类约 90 条
⑦ INSERT value_mappings                     受控词表对照
⑧ INSERT prompt_versions                    AI 字段
⑨ INSERT selection_rules                    该平台选品规则

ALTER TABLE  0        CREATE TABLE  0
```

**为什么「新字段」不需要改表**：因为 `marketplace_fields` 是**模板每一列的镜像**，
新平台有什么列就 INSERT 什么行，字段的类型 / 必填等级 / 合法值 / 长度限制
全都是这张表的列上的值，不是表结构。

**唯一会往回波及的情况**：新平台要一个我们从没采集过的产品事实。
那要 `INSERT canonical_fields` + `INSERT attribute_label_aliases` + 回头重解析源文件。
仍然 0 次 DDL，但是有数据工作。
→ 接新平台第一件事应该是跑这个差集查询，把缺口提前暴露：

```sql
-- 该平台 MANDATORY 字段里，有哪些还没有对应的内部字段
SELECT mf.field_key, mf.display_name
FROM marketplace_fields mf
WHERE mf.template_version_id = :tv
  AND mf.requirement_level = 'MANDATORY'
  AND NOT EXISTS (
    SELECT 1 FROM mapping_rules r
    WHERE r.mapping_set_id IN (:common, :category)
      AND r.target_field_key = mf.field_key);
```

---

## 11.2 场景二 · 把一条规则从「乘系数」改成「走 AI」

**同一个目标字段，换一种取数机制。**

### 改之前

```json
{ "target_field_key": "price::manufacturerSuggestedRetailPrice",
  "source_type":      "CANONICAL",
  "source_refs":      ["unit_price"],
  "transform_code":   "ARITHMETIC",
  "transform_config": { "op":"MULTIPLY", "factor":2.5 },
  "prompt_version_id": null,
  "output_path":       null }
```

### 改之后

```json
{ "target_field_key": "price::manufacturerSuggestedRetailPrice",
  "source_type":      "GENERATED",          ← 换
  "source_refs":      ["unit_price"],        ← 保留，现在是 prompt 的输入白名单
  "transform_code":    null,                 ← 清空
  "transform_config":  null,                 ← 清空
  "prompt_version_id": "<新建的 prompt>",     ← 填
  "output_path":       "$.value" }           ← 填
```

**同一行，同一套列，只是值不同。**

这是设计上刻意的：`mapping_rules` 是一个**带判别列的联合结构**——
`source_type` 决定哪几列有意义，AI 专用的两列本来就是可空的。
所以五种取数机制之间可以随意互换，行的形状不变。

### 完整操作步骤

```text
① 如果这个 mapping_set 还没跑过生产批次
   → 直接改那一行，完事

② 如果已经跑过（status = ACTIVE 且被某个 batch 引用过）
   → 复制成新版本再改（见下方 SQL），老版本原样保留
   → 老批次仍锁在旧版本，重新打开还是当时的结果

③ INSERT prompt_versions（如果还没有对应的 prompt）
④ 试跑验证（见 §11.4）
⑤ 新版本 status 改 ACTIVE，新批次自动使用
```

### 复制一个 mapping_set 到新版本

```sql
WITH ns AS (
  INSERT INTO mapping_sets
    (marketplace_id, marketplace_category_id, mapping_code, version,
     parent_mapping_set_id, status, created_by)
  SELECT marketplace_id, marketplace_category_id, mapping_code, version + 1,
         parent_mapping_set_id, 'DRAFT', :user
  FROM mapping_sets WHERE id = :old_id
  RETURNING id
)
INSERT INTO mapping_rules
  (mapping_set_id, target_field_key, target_field_instance, target_sheet,
   source_type, source_refs, transform_code, transform_config,
   prompt_version_id, output_path, expand_config,
   on_missing, fallback_config, apply_condition, sequence_no, active)
SELECT ns.id, r.target_field_key, r.target_field_instance, r.target_sheet,
       r.source_type, r.source_refs, r.transform_code, r.transform_config,
       r.prompt_version_id, r.output_path, r.expand_config,
       r.on_missing, r.fallback_config, r.apply_condition, r.sequence_no, r.active
FROM mapping_rules r, ns WHERE r.mapping_set_id = :old_id;
-- value_mappings 同样复制一份
```

**一条 SQL，不是手工重建 90 条规则。** 复制完只改那一行。

### ⚠️ 一个业务上的提醒（不是结构问题）

用 LLM 产出**数值型事实字段**（价格、重量、尺寸）是危险的，
和 `context.md` 的 AI 铁律冲突：

```text
事实存在  → 直接取 / 解析器 / 关系计算
事实不存在 → 缺失 / 人工 / 问供应商
只有营销文案 → AI 生成
```

而且 `prompt_versions.qa_config` 里的 `numeric_guard` 规定
「生成文本中出现的数字必须存在于 source_facts」——
对一个纯数字字段来说，这条规则会让 AI 只能原样回显输入，那就没意义了。

**结构上完全支持这么改**（这正是灵活性的意义），
但如果目标字段是价格这类事实，建议还是 `CANONICAL + ARITHMETIC`；
AI 留给标题、文案、卖点这类字段。

---

## 11.3 场景三 · 多个内部字段 → 平台分类对应的 prompt → AI → 平台字段

```json
{ "target_field_key":   "featureDescription::romanceCopy",
  "source_type":        "GENERATED",
  "source_refs":        ["description","collection_name","fabric_type",
                         "seat_width","seat_depth","weight_capacity"],
  "prompt_version_id":  "<WF_ACCENT_CHAIR_ROMANCE v1>",
  "output_path":        "$.romance_copy",
  "on_missing":         "REVIEW" }
```

**纯 INSERT，0 次 DDL。** 几个要点：

```text
① source_refs 是 JSONB 数组，几个字段都行，加减字段就是改数组

② 「对应平台和类型的 prompt」不需要 mapping_rule 操心
   prompt_versions 自己带 marketplace_id + marketplace_category_id
   mapping_rule 只要指过去

③ 同一个 prompt 产出多个字段 → 多条 rule 共用 prompt_version_id，
   只是 output_path 不同 → 执行器按 (batch_item, prompt_version) 去重，只调一次 API

④ source_refs 同时是 AI 的输入白名单
   → internal_only_info（成本、供应商、工厂报价）物理上进不去
```

### 激活前必须校验的一件事

`output_path` 指向的路径，必须能在 `prompt_versions.output_schema` 里解析出来。
不然跑批时才会发现 AI 返回的 JSON 里没这个键。

```sql
-- 找出 output_path 与 prompt 的 output_schema 对不上的规则
SELECT r.id, r.target_field_key, r.output_path, p.prompt_code
FROM mapping_rules r
JOIN prompt_versions p ON p.id = r.prompt_version_id
WHERE r.source_type = 'GENERATED'
  AND r.mapping_set_id = :set_id
  AND NOT jsonb_path_exists(p.output_schema, ('$.properties' || ltrim(r.output_path,'$'))::jsonpath);
```

---

## 11.4 改完规则怎么验证 —— 试跑，不落库

改规则最怕「改完不知道对不对，只能整批跑一遍看」。
不需要为此加表，一个 RPC 就够：

```text
preview_mapping(batch_item_id, mapping_set_id)
  → 用指定的（草稿）映射集重算这个 item 的全部字段
  → 返回结果，但不写 batch_field_values
  → 可以和当前 ACTIVE 版本的结果并排对比
```

典型用法：挑 3–5 个有代表性的产品试跑，
确认没有 `VALUE_UNMAPPED`、数值对得上、AI 输出符合预期，再激活新版本。

---

## 11.5 三个场景的共同结论

```text
                          改表结构   改代码   新增数据
新增一个 marketplace         ✗        ✗        ✓
规则从确定性换成 AI           ✗        ✗        ✓
新增一条 AI 生成规则          ✗        ✗        ✓
```

**唯一的「成本」是版本纪律**：已经跑过生产批次的映射集不能直接改，
要复制成新版本。但复制是一条 SQL，不是手工重建。

而这个成本换来的是：**任何一个历史批次，半年后重新打开，
看到的还是当时的字段布局、当时的映射规则、当时的提示词。**
