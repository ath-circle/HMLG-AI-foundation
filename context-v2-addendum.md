# Context v2 Addendum — 基于 Partial Reference 实际文件的修订

> 本文件不替代 `context.md`，而是在其之上做三件事：
> 1. 列出真实文件推翻/补充了 `context.md` 的哪些假设（**必须改**）
> 2. 列出真实文件证明风险比预想低的部分（**可以放心**）
> 3. 对之前提出的 7 个难点给出**可执行方案**
>
> 所有数字都来自对 `Partial Raferance/` 下 8 个文件 + 20 个 marketplace template 的实际解析。

---

# Part 0 — 一句话结论

参考文件的帮助**非常大**，而且方向出乎意料：

```text
它没有让架构变复杂，
反而证明了 80% 的工作是确定性解析，AI 面积只有 2 个字段。

真正的风险从「AI 会不会编造」
转移到了「多来源同字段谁优先 / 三套 taxonomy 怎么对齐 / New Arrival 怎么解析」。
```

7 个难点里：**4 个已解决**、**2 个有明确方案**、**1 个降级为非问题**。
但同时暴露了 **7 个 `context.md` 里没有的新问题**，其中 3 个是硬伤，必须在建表前改掉。

---

# Part 1 — 必须修改 `context.md` 的部分

## 1.1【硬伤】漏掉了最重要的一个 Source Type

`context.md` §6 说「目前真实 ERP Catalog 已经包含大量字段，例如 Model / Description / Long Description / Categories / UPC Code / Feature 1-10 / Additional Dimension 1-10 / Unit Price / URL …」

**这个字段清单描述的不是 `Catalog - by model.xlsx`，而是 `Export Product Download Sheet(from website dashboard).xlsx`。**

两者完全不同：

| | Export Product Download Sheet（网站后台导出） | Catalog - by model.xlsx（ERP 导出） |
|---|---|---|
| 行数 | 4,938 products | 92 rows |
| 定位 | **面向内容/电商**的产品资料 | **面向物流/财务**的 ERP 主档 |
| 独有字段 | Long Description、Categories、Feature 1-10、Additional Dimension 1-10、Fabric Color/Content/Cleaning Code/Type、UNIT PRICE、PROMO PRICE、AVAILABILITY、URL | Location、Vendor、On Hand QTY、Loading Port、HTS、ECCN、Avg Landed Cost、FOB Cost、MLength/MWidth/MHeight/MWeight、IPack/ILength/…、Carton_Pallet、Second_ID、Third_ID、Trigger Qty、Replenish Qty |
| 结构 | 3 个 sheet：`Catalog` / `Image Link` / `Bundle` | 单 sheet |

**修改办法**：`source_type` 增加一项，并明确各自职责。

```text
WEBSITE_EXPORT     ← Export Product Download Sheet（内容层主源）
  ├ Catalog       → product_info_master + product_attributes
  ├ Image Link    → product_assets（最多 61 个 image slot/model）
  └ Bundle        → product_relations

CATALOG_MODEL      ← Catalog - by model（物流/成本层）
CATALOG_MASTER     ← Catalog - by master（关系层）
PRODUCT_INFO       ← Product Info Sheet（工厂规格层，144 列）
NEW_ARRIVAL
MARKETPLACE_TEMPLATE
```

**并且必须新增一张表**（`context.md` 完全没有）：

因为同一个字段会同时出现在 3 个来源（例：CBF 在 WEBSITE_EXPORT / CATALOG_MODEL / PRODUCT_INFO 都有，且数值可能不同），需要显式的来源优先级：

```sql
-- 新增 #22
canonical_field_source_priority
  id UUID PK
  canonical_field_id UUID FK
  source_type TEXT              -- WEBSITE_EXPORT / CATALOG_MODEL / PRODUCT_INFO ...
  priority INT                  -- 1 = 最高
  conflict_policy TEXT          -- PREFER_HIGHEST / FLAG_IF_DIFFERENT / ALWAYS_FLAG
  tolerance JSONB               -- 例 {"type":"numeric_pct","value":2}
  active BOOLEAN
```

### 已确认的设计意图（用户 2026-08-25 澄清）

> 「用网站导出的那个作为 product info master 的**一部分字段的参考**，
> 上传 product info sheets folder 来**完整内容填写**。」

所以这不是「两个源打架」，而是**两趟构建（two-pass build）**：

```text
Pass 1  WEBSITE_EXPORT（广而浅）
        4,938 个产品全量铺底
        → 提供内容层字段：Long Description / Feature 1-10 /
          Additional Dimension 1-10 / Category / Price / URL / Fabric
        → product_info_master 先有一条「参考底稿」

Pass 2  PRODUCT_INFO Sheets（窄而深）
        每份只覆盖几个 model（样本文件：5 个），但有 144 列
        → 补齐 Pass 1 没有的：包装标准 / 碳裂强度 / 面料构造 /
          机构品牌 / 座椅构造 / 泡棉密度 / 腿部材质 …
        → 并对 Pass 1 已有字段做「确认或修正」

Pass 3  CATALOG_MODEL / CATALOG_MASTER（权威口径）
        物流财务字段 + MBS 关系
```

因此 `canonical_field_source_priority` 的语义要写清楚是
**「谁能覆盖谁」**，不是「谁先写入」：

```text
内容层字段（Long Description / Feature / Category / Price / URL）
  WEBSITE_EXPORT = 权威        PRODUCT_INFO 不覆盖

规格层字段（Seat Depth / 包装标准 / 碳裂强度 / 面料构造 / 泡棉密度）
  PRODUCT_INFO   = 权威（144 列最细）
  WEBSITE_EXPORT 只在 PRODUCT_INFO 缺失时兜底

物流财务字段（CBF / Gross Weight / Net Weight / Carton Dim / Country）
  CATALOG_MODEL  = 权威（财务口径）
  与其他来源差异 > 2% → FLAG_IF_DIFFERENT，写 batch_issues 但不阻塞

Master/Component 关系
  CATALOG_MASTER = 权威，WEBSITE_EXPORT.Bundle 兜底
```

★ **关键约束**：Pass 2 的空值**永远不能覆盖** Pass 1 的已有值。
Product Info Sheet 大量列是空的（样本里 144 列大约一半为空），
如果按「后写入者胜」会把底稿洗掉。写进 `conflict_policy`：

```text
conflict_policy = NEVER_OVERWRITE_WITH_NULL   （所有字段默认）
```

---

## 1.2【硬伤】UPC 不是单值，是「每个 Marketplace 一个」

> **用户已确认**：「因为我们自己的 catalog 和各个 marketplace 都有个自己的 UPC，
> 所以 product info master 也是一个各个 UPC 映射。」—— 理解一致，下面只补实现方式。

`context.md` §24.3 写的是 `upc_code TEXT`。

实际数据（`Catalog - by master.xlsx`）：

```text
Model:         6153-2429
UPC_Code:      194840365716 / 194840390022 / 194840390619 / 194840392217 / 194840402404
UPC Code Type: HMLG        / OVSTK        / AMZLEX       / WMDV        / WFAIR
```

而且交叉验证成立 —— Wayfair 模板里 `4208BLK-1` 填的 UPC 是 `194840391173`，
和网站导出里 HMLG 口径的 `194840266273` **不是同一个**。

**修改办法**：

```sql
-- product_info_master 保留一个「主 UPC」用于内部识别
upc_code_primary TEXT          -- HMLG 口径

-- 新增 #23：每个 marketplace 的识别码
product_marketplace_identifiers
  id UUID PK
  product_id UUID FK
  marketplace_id UUID FK
  identifier_type TEXT         -- UPC / GTIN / ASIN / SKU / LISTING_ID
  identifier_value TEXT
  source_record_id UUID
  active BOOLEAN
  UNIQUE(product_id, marketplace_id, identifier_type)
```

`UPC Code Type` 的取值（HMLG / OVSTK / AMZLEX / WMDV / WFAIR）直接就是
`marketplaces.marketplace_code` 的种子数据 —— 注意实际是 **5 个**，
不是 `context.md` 里写的 4 个（多一个 WMDV = Walmart，AMZLEX = Amazon Lexicon）。

### 为什么用独立表而不是 master 上加 5 列

加列（`upc_hmlg` / `upc_ovstk` / …）看起来更简单，但：

```text
✗ 新增一个 marketplace 要改表结构（DDL）
✗ HMLG 本身不是 marketplace，混在一起语义不清
✗ 以后还要存 ASIN / GTIN / Listing ID，列会爆
✓ 独立表天然支持「一个 model 在某平台没有 UPC」的情况
```

**但 VBA 端不需要感受到这个复杂度** —— 建一个扁平视图给它用：

```sql
CREATE VIEW v_product_upc AS
SELECT
  p.model_number,
  p.upc_code_primary                                    AS upc_hmlg,
  MAX(CASE WHEN m.marketplace_code='OVSTK'  THEN i.identifier_value END) AS upc_ovstk,
  MAX(CASE WHEN m.marketplace_code='AMZLEX' THEN i.identifier_value END) AS upc_amzlex,
  MAX(CASE WHEN m.marketplace_code='WMDV'   THEN i.identifier_value END) AS upc_wmdv,
  MAX(CASE WHEN m.marketplace_code='WFAIR'  THEN i.identifier_value END) AS upc_wfair
FROM product_info_master p
LEFT JOIN product_marketplace_identifiers i
       ON i.product_id = p.id AND i.identifier_type='UPC' AND i.active
LEFT JOIN marketplaces m ON m.id = i.marketplace_id
GROUP BY p.id, p.model_number, p.upc_code_primary;
```

VBA 查这个 view 就是一行一个 model、一列一个平台，和现在的 Excel 习惯完全一致。

### 解析规则（确定性，无需 AI）

```text
UPC_Code      = "194840365716 / 194840390022 / 194840390619 / 194840392217 / 194840402404"
UPC Code Type = "HMLG        / OVSTK        / AMZLEX       / WMDV        / WFAIR"
        ↓ 按 " / " 同步 split，按位置配对
        ↓ 两边长度不一致 → batch_issues(UPC_TYPE_MISMATCH)
HMLG   → product_info_master.upc_code_primary
其余   → product_marketplace_identifiers
```

---

## 1.3【硬伤】New Arrival 不是「一行一个 model」

`context.md` §14 假设 New Arrival 是平表。实际不是：

```text
R8:  2496K-1CK* | California King Bed | 429 |  | 79.5 x 89.5 x 61H | • Oak veneer            | *封面 | Aeon | ... | Modern & Contemporary | Transitional
R9:  2496K-1EK* | Eastern King Bed    | 429 |  | 79.5 x 83 x 61H   | • Chenille headboard... |      |      |
R10: 2496-1*    | Queen Bed           | 329 |  | 64 x 83 x 61H     | • Ball bearing glides   |      |      |
R11: 2496-4     | Night Stand         | 169 |  | 27 x 18 x 26H     |                         |      |      |
R12: 2496-5     | Dresser             | 399 |  | 68 x 18 x 36H     |
R13: 2496-6     | Mirror              | 102 |  | 44 x 1.5 x 40H    |
R14: 2496-9     | Chest               | 329 |  | 38 x 18 x 55H     |
R15: 2496-1*4   | 4pc Set (QB+NS+DR+MR)| 999 |
R16: (空行 = 分组结束)
```

需要处理的实际规律：

| 现象 | 规则 |
|---|---|
| **空行分隔 collection block** | 连续空行 = block 边界 |
| **Features 是 block 级，不是 row 级** | F 列纵向罗列，属于整个 collection，不属于 R8 那一行 |
| **Collection Name 只写在 block 首行** | 向下填充至 block 结束 |
| **Style#1-3 / Color#1-3 逐行重复但可能缺** | 向下填充 |
| **block 末尾重复 hero item（只有型号+价格）** | R20 `B2045PMTT-1* \| Twin/Twin Bunk Bed \| 279` —— 封面图标记，**不是新 item**，必须去重 |
| **中文批注混在数据列** | G 列 `*封面`、`* 这两款放在一起` → 丢进 `additional_product_info.internal_notes` |
| **Set 行** | `2496-1*4 \| 4pc Set (QB+NS+DR+MR)` → 走 product_relations，不是普通 item |
| **`*` 后缀 = master/bundle** | 见 1.4 |

**修改办法**：`source_records` 增加 block 概念。

```sql
source_records
  + block_no INT NULL           -- collection block 序号
  + block_role TEXT             -- HERO / MEMBER / SET / REPEAT_MARKER
  + block_payload JSONB         -- block 级共享字段（features / collection / copy）
```

解析器输出 `raw_payload`（行原样）+ `block_payload`（block 共享）+ `normalized_payload`（合并后）。
**这是整个项目最难的一个 parser**，建议单独排一个 sprint。

### ★ 用 MBS 来消解 New Arrival 的歧义（用户确认的做法）

New Arrival 自己不带 MBS 标记，但每一行的 `Item No.` 都能回查（见 §1.4）：

```text
New Arrival 每一行
      ↓ Item No. 查 Catalog by model
Single=1 / Master=1 ?
      ↓
   ┌──┴──────────────────────────────────┐
   M                                      S 或 B
   ↓                                       ↓
查 Catalog by master 展开组件            S → 直接作为 batch_item
├ 组件全部存在 → 正常                    B → 再查 sellable_standalone
└ 缺组件      → BLOCKED                       ├ true  → 作为 batch_item
                                              └ false → 不上架，仅作为 M 的组件
```

这一步同时解决了前面几个 New Arrival 的解析难题：

| New Arrival 现象 | 用 MBS 怎么判 |
|---|---|
| `2496K-1CK*` / `2496-1*4` | 含 `*` → **M**，必须能在 by-master 展开 |
| `2496-4` Night Stand | 查 by-model = Single，且不在任何 master 里 → **S** |
| `B2045PM-T` Toy Boxes | Single 且非组件 → **S**（虽然和 bunk bed 同一个 block） |
| `BF-CRA-ET` | Single 但**是** `BF-CRA-ET*2` 的组件 → **B**，且无 `(n/N)` 前缀 → 可单独上架 |
| block 末尾重复行（R20 `B2045PMTT-1*`） | 同 block 内 Item No. 已出现过 → `block_role = REPEAT_MARKER`，跳过 |
| `2496-1*4 \| 4pc Set (QB+NS+DR+MR)` | 含 `*` → **M**，走 product_relations |

**推论**：New Arrival Parser 必须在 Catalog by model / by master **之后**跑，
因为它依赖 MBS 查表。落地顺序见 Part 4（已相应调整）。

若 Item No. 在 by-model 查不到 → `batch_issues(MODEL_NOT_IN_CATALOG)`，
这也正是 `context.md` §15 想表达的覆盖度校验。

---

## 1.4【核心】MBS 分类 —— 已在数据中 100% 验证，零例外

> **用户已确认**：「要参考 MBS 类别，S Single 单品参考 Catalog by model 的号码，
> M Master 套装要看 Catalog by master 的 M master 套装和 B 组件号码。」

这是整个 Product Layer 的**主键概念**，`context.md` 完全没有。已用全量数据验证。

### 推导规则

```text
M (Master 套装)
  Catalog by model.Master flag = 1
  ⟺ model_number 含 '*'
  ⟺ Catalog by master 里存在 Master SN = 0 的头行

B (Bundle Component 组件)
  Catalog by model.Single flag = 1
  AND 出现在 Catalog by master 的 Master SN >= 1 行（作为 Single 列的值）

S (Single 单品)
  Catalog by model.Single flag = 1
  AND 从未在 Catalog by master 里作为组件出现
```

### 验证结果（`Catalog - by model` 88 个 model 全量）

```text
Single=1 Master=0              72
Single=0 Master=1              16          ← 两者互斥，无第三种组合

M                              16
B                              38
S                              34
                              ───
                               88  ✓

一致性检查（全部 0 例外）：
  Master flag=1 但型号不含 '*'                    0
  型号含 '*' 但 Master flag ≠ 1                    0
  Master flag=1 但 by-master 里没有 SN=0 头行       0
  by-master 的组件在 by-model 里找不到              0
```

**三个信号（flag / `*` / by-master 头行）完全互相印证** —— 
意味着任意一个源缺失时，另外两个可以交叉校验，也可以互为兜底。

### ★ B 还要再分两类（对 Workflow 1 选品至关重要）

38 个组件里，**不是每个都不能单独卖**。判别信号在 Description 前缀：

```text
PART_ONLY（26 个）— Description 以 (n/N) 开头 → 只能作为组件，不可单独上架
  (1/3) Bunk Bed - Twin/ Twin Headboard & Footboard
  (2/3) Armless 2-Seater with Pull-out Bed
  (3/3) Right Side Chaise with Hidden Storage
  (1/2) Dining Table Top
  (2/2) Dining Table Base

SELLABLE（12 个）— 无 (n/N) 前缀 → 既是组件，也能单独上架
  9747BU-2   Love Seat            （同时是 9747BU*2 的组件）
  9747BU-3   Sofa
  9745DG-2 / 9745DG-3 / 9746GY-2 / 9746GY-3 / 9177WABEG-2 / 9177WABEG-3
  6066NNS    Side Chair           （同时是 6066NN-54RD*5 的组件）
  2423BR-36  Round/Oval Counter Height Table
  2423BR-24  Counter Height Chair
  BF-CRA-ET  Twin XL Adjustable Bed Frame  （同时是 BF-CRA-ET*2 的组件）
```

正则：`^\(\s*\d+\s*/\s*\d+\s*\)` 命中 → `sellable_standalone = false`

这直接影响 Selection：`PART_ONLY` 的 B 件**永远不进 marketplace**，
无论 Selection Guide 怎么写；`SELLABLE` 的 B 件要照常走选品规则。

### 其他已验证事实

```text
✓ 组件可属于多个 master（多对多，product_relations 设计正确）
    6066NN-54RD   → 6066NN-54RD*  +  6066NN-54RD*5
    6066NN-54RDB  → 6066NN-54RD*  +  6066NN-54RD*5

✓ 关系只有一层，不嵌套（不需要递归展开）
    6066NN-54RD*5 (5pc Set) 的组件是 6066NN-54RD / 6066NN-54RDB / 6066NNS×4
    —— 它直接列出叶子件，不引用 6066NN-54RD*（2pc master）

✓ '*' 后缀的语义可读出件数/构型
    9747BU*2        → 2 件套
    6066NN-54RD*5   → 5 件套（TB + 4S）
    8317BLK*33LRC   → 3 件 sectional，Left 角 + RC chaise
    BF-CRA-ET*2     → 2 张 Twin XL 拼 Split King
    ⚠ 建议只用来做人工可读标签，件数以 by-master 的 QTY 求和为准
```

### 落库方式

`product_info_master` 增加两列（都由 parser 推导，不需人工填）：

```sql
product_info_master
  + mbs_type TEXT              -- 'M' / 'B' / 'S'
  + sellable_standalone BOOLEAN DEFAULT true   -- (n/N) 前缀命中则 false
```

`batch_items.item_role` 直接取 `mbs_type`（`context.md` §24.19 已有该字段，
之前语义是空的，现在有明确定义了）。

### 对 Workflow 1 校验的影响（改写 `context.md` §15）

```text
mbs_type = S
  必需：Catalog by Model + Product Info
  不需要：Catalog by Master
  → 这就是用户说的「S Single 单品参考 Catalog by model 的号码」

mbs_type = M
  必需：Catalog by Model + Catalog by Master + 全部组件的 Product Info
  → 任一组件缺 Product Info ⇒ 整个 M BLOCKED
  → 这就是 `context.md` §15 举例的 2496K-1CK* → CATALOG_MASTER_MISSING

mbs_type = B 且 sellable_standalone = false
  不进 Workflow 1 选品，只作为 M 的组件被引用
  但仍需 Product Info（因为 M 要靠它算 Included Components / 总件数 / 组件 UPC）

mbs_type = B 且 sellable_standalone = true
  按 S 的规则走选品
```

新增 `batch_issues.issue_type`：

```text
MASTER_COMPONENT_MISSING        M 在 by-master 里找不到展开
COMPONENT_PRODUCT_INFO_MISSING  M 的某个组件缺 Product Info
MBS_SIGNAL_CONFLICT             flag / '*' / by-master 三个信号不一致
```

---

## 1.5 两个 Bundle 源的行格式不一样（parser 必须区分）

```text
Catalog - by master.xlsx
  Master SN = 0        → master 头行（Master 列有值，Single 空）
  Master SN = 1..N     → 组件（Master 列**也**有值，Single 有值，QTY 有值）
  Master SN = 空       → 独立单品（不属于任何 master）

Export Product Download Sheet → Bundle sheet
  Master SN = 1        → master 头行（Master 有值，Single 空）
  Master SN = 2..N     → 组件（Master **空**，Single 有值，QTY 有值）
```

注意第二种是 **1-based 且 Master 列不向下填充**，第一种是 **0-based 且填充**。
写成一个 parser 但两个 profile。

另外 Bundle sheet 的 master 行里：

```text
Carton Dimension = 1303K-3CK:90.5"L*16"W*6.75"H;1303K-2:84.25"L*24.25"W*21"H;1303K-1:83.5"L*44.25"W*8.25"H
UPC Code         = 194840250517;194840250524;194840250531
```

即 master 行的 carton/UPC 是**组件拼接串**，不要当成 master 自己的属性存 —— 
应由 Relationship Resolver 从组件计算，正好印证 `context.md` §12 的设计。

---

## 1.6 存在四套互不相同的 Taxonomy，必须显式建 crosswalk

| 来源 | 样例 | 规模 |
|---|---|---|
| WEBSITE_EXPORT `Categories` | `Seating;Accent Chairs`、`Dining;Dining Room Chairs` | **82 distinct**，`;` 分层，多品类用 ` \| ` 分隔 |
| PRODUCT_INFO `TYPE` | `ACCENT CHAIR`、`LOVE SEAT`、`SECTIONAL` | 11 值（data validation 封闭列表） |
| Selection Guide `Category` + `Item Type` | `Upholstery` + `Accent Chair`、`Bedroom` + `Metal Bed` | 47 组合 |
| Marketplace taxonomy | `Home & Garden\Furniture\Living Room Furniture\Living Room Chairs` | 每个 marketplace 一套 |

`context.md` 只有一个 `internal_category_code`，不够。

**好消息**：旧 VBA 的 `CFG_TemplateMap` 已经解决了这个问题，而且带 alias：

```text
TEMPLATE-ADJUSTABLE-BED-FRAMES | Bedroom | Adjustable Bed Frame  | 191B | ...
TEMPLATE-ADJUSTABLE-BED-FRAMES | Bedroom | Adjustable Bed Frames | 191B | ...   ← 复数别名
TEMPLATE-ADJUSTABLE-BED-FRAMES | Bedroom | Adj Bed Frame         | 191B | ...   ← 缩写别名
```

**修改办法**：新增一张 crosswalk 表（把 CFG_TemplateMap 直接搬进来）。

```sql
-- 新增 #24
category_crosswalk
  id UUID PK
  internal_category_code TEXT      -- 内部标准，如 UPH_ACCENT_CHAIR
  internal_category TEXT           -- Selection Guide 口径：Upholstery
  internal_item_type TEXT          -- Selection Guide 口径：Accent Chair
  alias_source TEXT                -- WEBSITE_CATEGORY / PI_TYPE / SELECTION_GUIDE / FREE_TEXT
  alias_value TEXT                 -- 'Seating;Accent Chairs' / 'ACCENT CHAIR' / 'Adj Bed Frame'
  confidence TEXT                  -- EXACT / ALIAS / FUZZY
  active BOOLEAN
  UNIQUE(alias_source, alias_value)
```

Workflow 1 校验时如果 alias 查不到 → `batch_issues.issue_type = CATEGORY_UNMAPPED`，人工补一行 alias 即可，不需要改代码。

---

## 1.7 Marketplace SKU 是可推导的，不需要 AI 也不需要人工

```text
Overstock: 194S8405-1SW      = "194S" + 8405-1SW
Wayfair:   20S4208BLK-1      = "20S"  + 4208BLK-1
```

前缀是每个 marketplace（甚至每个账号，Wayfair vs Wayfair_LA）的常量。

**修改办法**：`marketplaces` 增加

```sql
marketplaces
  + sku_prefix TEXT
  + sku_pattern TEXT        -- 例 '{prefix}{model}'
```

对应一条 `mapping_rules`：`source_type = COMPUTED`，`transform_code = MARKETPLACE_SKU`。

---

# Part 2 — 参考文件证明「风险比想象低」的部分

## 2.1 AI 面积只有 2 个字段（不是几十个）

旧 VBA `CFG_FieldMap` 共 430 条 mapping rule，Source Type 分布：

```text
ProductInfo   277   (64%)
ERP           112   (26%)
Default        21    (5%)
Review         13    (3%)
Derived         2
AI              2    ← 只有 Product Name 和 Description
```

**并且 Description 本身还是一个固定 HTML 模板**，看真实 Overstock 提交内容：

```html
<p><strong>|| Fremont &amp; Park &ndash; Nook Collection ||</strong></p>   ← 常量 + Collection Name
<p>Add a touch of modern elegance ... elevate any decor.<br /><br />       ← ★ 唯一的 AI 段落
<strong>Highlights</strong></p>
<ul>
  <li>Plywood frame</li>                                                  ← ERP Feature 1
  <li>High-density foam padding over pocket coils</li>                    ← ERP Feature 2
  <li>Jacquard fabric upholstery</li>                                     ← ERP Feature 3 … 原文照搬
</ul>
<p><strong>Product Dimension</strong></p>
<ul>
  <li>Overall Gross Weight: 99.00 lbs</li>                                ← Gross Weight
  <li>Overall Dimension: 38.5 x 37.5 x 40H</li>                           ← Setup Size
  <li>Seat Width: 21"</li>                                                ← Additional Dimension 1 原文照搬
  <li>Weight Capacity: 300.0 lbs</li>                                     ← Feature 中解析出的
</ul>
<p><strong>Care Instruction</strong></p>
<ul><li>Fabric Cleaning Code (S): Clean with dry cleaning solvent only</li></ul>  ← 由 code 查表
```

**结论**：真正的 AI 输出 = **1 个 title + 1 段 romance copy**。
其余全是 template slot filling，AI 连碰都不该碰。

这几乎把难点 #1（AI 编造事实）从架构级风险降成了 prompt 级细节。

---

## 2.2 自由文本解析：99.9% 可确定性解析（已量化）

对 `Export Product Download Sheet` 全部 4,938 个产品做了统计：

### Additional Dimension 1-10

```text
非空值总数              17,767
不符合 "Label: value"      17   ← 0.096%
distinct label            168
```

失败的 17 条全部是同一类小问题，且可以再加一条正则救回：

```text
Arm width 3"              ← 缺冒号（12 条）
Assembly required         ← 不是尺寸，是 feature 串位（2 条）
Trundle 77 x 40 x 12      ← 缺冒号 + 复合尺寸（3 条）
```

Top 20 label 覆盖约 85%：

```text
1966 seat height     1599 seat depth      1541 seat width      1450 arm height
 928 doorway width    856 arm width        724 headboard width  706 drawer interior
 705 headboard height 703 footboard height 686 footboard width  670 rail to floor
 601 required back clearance to recline    583 fully reclined height
 577 fully reclined length                 527 leg height       461 pillow dimension
 215 shelf interior   187 corner seat      172 armless chair    158 apron to floor
```

### Setup Size

```text
distinct 形态            40
N x N x NH             3,697  (75%)
Top 10 形态累计          ~96%
剩余为复合型：Table: N x N x NH, Chair: N x N x NH  等（Set 商品）
```

### Freight Type

```text
F=2516  G2=1475  G=556  G1=190  70=1(脏数据)
```

**结论**：一个约 200 行的确定性 parser + 一张 label alias 表就能到 ~99%。
**这一块完全不需要 LLM。** 难点 #3 解决。

---

## 2.3 Marketplace Template 是可解析的（每家一个 profile）

四家结构差异很大但都规整，`template_structure JSONB` 的设计**够用**：

### Wayfair（最规范）
```text
R1  机器字段码   core::supplierPartNumber   ← 稳定 ID，跨版本可对齐
R2  分组名(合并) Basic Information / Variants / Pricing / ...
R3  必填等级     Required / Recommended / Conditional / Additional
R4  显示名       Supplier Part Number
R5  帮助文本     "Must be less than 64 characters and must be unique..."  ← 含验证规则
R6  数据类型     Text / Select / Number / Whole Number / Yes or No
R7  Default Row  默认值（Lead Time=24, Flat Pack=Yes ...）
R8+ 数据
外挂：Valid Values sheet（902 行，一列一个字段的合法值）→ allowed_values
      hidden WAYFAIR_USE_ONLY / Additional Cartons|Images|Videos|Documents|Chemicals
⚠ 字段码会重复（variantGrouping::variantGrouping ×3），主键须含列序号
```

### Overstock（含机器可读 taxonomy）
```text
R1  Home & Garden\Furniture\Living Room Furniture\Living Room Chairs
R4  {"tabName":"Living Room Chairs","store":"Home & Garden","department":"Furniture",
     "category":"Living Room Furniture","subcategory":"Living Room Chairs"}   ← 直接入库
R6  Product / Variation / Product-Variation 作用域
R7  表头名
R8+ 数据
外挂：Field Definitions sheet（字段说明）；veryHidden "hs" sheet 存下拉列表（hidden2..hidden6）
⚠ 长度限制藏在 dataValidation 公式里，可直接收割：
   LEN($B8)<=100 / LEN($C8)<=20 / LEN($D8)<=128 / AND(LEN($E8)<=4000,LEN($E8)>=128)
   → 直接写入 marketplace_fields.validation_config
```

### Home Depot（Stibo STEP smartsheet，最麻烦）
```text
R3   GUID 属性 ID：0d96a759-6ab3-424c-9b73-3aec0d09d2f6   ← 稳定 ID
R10  表头（含说明）："* Enter New Product Name (120)"
R11+ 数据
LOV 在 veryHidden 的 STEPLOV sheet；文件是 .xlsm（带宏）
⚠ 显示名里混着指令文本，必须用 GUID 而不是显示名做 field_code
```

### Amazon
```text
⚠ 提供的不是 listing template，是 Lexicon 的 Catalog / Lineup / Drop List
   → Amazon 的真正 new-item template 仍然缺，暂不排期
```

**结论**：难点 #9 解决 —— 但 `template_versions` 必须加 `parse_profile` 字段
指明用哪套解析逻辑（`WAYFAIR_7ROW` / `OVSTK_JSON` / `THD_STEP`）。

---

## 2.4 旧 VBA 是一个已经跑通的完整原型 —— 迁移工作是「导数据」不是「做设计」

`Previouse VBA.xlsm` 里的 sheet 结构和 Supabase 表几乎一一对应：

| VBA sheet | 内容 | → Supabase |
|---|---|---|
| `CFG_SelectionRules` | 47 条，含 Rule ID / Category / Item Type / Selection / Size / Package / Other / Active / Status | `selection_rules` |
| `CFG_TemplateMap` | 24 个 template + 别名，含 Marketplace Code / Taxonomy Path / Template File / **Sheet Name / Header Row / Data Start Row** | `marketplace_categories` + `template_versions` + `category_crosswalk` |
| `CFG_FieldMap` | **430 条**，含 Template ID / Target Field / Source Type / Source Rule / Fallback Rule / Transform / Required / Apply To / On Missing / Status | `mapping_sets` + `mapping_rules` |
| `CFG_Defaults` / `CFG_Codes` / `CFG_NMFC` | 常量与代码表 | `mapping_rules(STATIC)` + 查表 |
| `CFG_AI_Prompts` | prompt 文本 | `prompt_versions` |
| `01_Review_Selection` / `02_Review_AI` | 人工审核界面 | `batch_items` / `batch_field_values` |
| `03_Exceptions` | 异常清单 | `batch_issues` |
| `04_QA_Summary&Run_Log` | 运行日志 | `batches.summary` |

而且 `CFG_FieldMap` 里 `Template ID = ALL`（44 条）就是 `context.md` §19/§26 说的
**Marketplace Common Field**，说明「common + category 继承」这个设计**在生产里已经验证过了**。

`CFG_FieldMap` 的列结构和 `mapping_rules` 几乎逐列对应：

```text
Template ID    → mapping_set_id (via TemplateMap)
Target Field   → target_ref
Source Type    → source_type   (ProductInfo/ERP/Default/Review/AI/Derived)
Source Rule    → source_ref
Fallback Rule  → fallback_config
Transform      → transform_code (TitleCase/Material/AssemblyAttribute/Numeric/
                                 LTLOnly/FedexSpelling/CountryMarketplace/AssemblyYesNo)
Required       → required
On Missing     → on_missing    (Error/Blank/Review)
Status         → active / notes
```

**结论**：Phase A 应该先做**迁移脚本**，把这 430+47+24 条配置导入 Supabase，
而不是从零设计 mapping 语义。

---

# Part 3 — 七个难点的最终方案

## #1 LLM 抽取可信边界 —— 大部分消解，剩下的用「模板槽位 + grounding」

**新认知**：AI 只负责 Product Name + Romance Paragraph，两者都是**营销文案**，
本来就不存在「编造事实」的问题域 —— 事实字段全部走确定性 mapping。

**方案**：

1. **Description 拆成模板槽位**，AI 只填一个 slot：
   ```sql
   prompt_versions.output_schema = {
     "type":"object",
     "properties":{"romance_paragraph":{"type":"string","minLength":300,"maxLength":900}},
     "required":["romance_paragraph"],
     "additionalProperties": false
   }
   ```
   其余 `<ul>` 由 `transform_code = OVSTK_DESCRIPTION_HTML` 拼装，AI 碰不到。

2. **Grounding 靠输入白名单**：prompt 的 user_template 只注入
   `batch_field_values.source_facts` 里已解析出的 canonical 值，
   不注入原始 workbook。AI 没见过的东西自然写不出来。

3. **强制 QA 规则**（写进 `prompt_versions.qa_config`，由 Workflow 2 执行，不是靠 AI 自觉）：
   ```json
   {
     "numeric_guard": "生成文本中出现的所有数字必须存在于 source_facts",
     "forbidden_claims": ["waterproof","fireproof","organic","certified","warranty"],
     "required_length": {"min":300,"max":900},
     "on_violation": "WRITE_ISSUE"    // → batch_issues(AI_QA_FAILED)，不自动通过
   }
   ```
   `numeric_guard` 是关键：营销段落里唯一可能编造事实的就是数字（尺寸、承重、件数），
   做一次正则抽数 + 集合比对就能全部拦住。

4. **抽取类任务（Case B 未知 workbook）** 才用 `confidence`：
   ```text
   confidence >= 0.9  → review_status = AUTO_APPROVED
   0.6 - 0.9          → review_status = NEEDS_REVIEW  + batch_issues(LOW_CONFIDENCE)
   < 0.6 或 null      → 丢弃，写 batch_issues(EXTRACTION_FAILED)，进人工
   ```
   这条规则写在应用层，不靠 schema 保证。

---

## #2 Record-level Diff —— 用「规范化字段指纹」，不做整行比对

**方案**：

1. **入库时算三个 hash**（存在 `source_records`）：
   ```sql
   source_records
     + payload_hash TEXT        -- normalized_payload 全量 hash
     + fact_hash TEXT           -- 只含「事实字段」的 hash（排除价格/库存/日期等易变字段）
     + field_hashes JSONB       -- {"seat_depth":"a1b2","gross_weight":"c3d4", ...} 逐字段
   ```

2. **判定逻辑**（全部确定性，无需 AI）：
   ```text
   fact_hash 相同         → 无实质变化，自动 Keep Existing，不打扰人
   fact_hash 不同          → 用 field_hashes 做 key 级 diff，只列出变了的字段
   新来源有、旧的没有       → ADDED（默认建议 Use New）
   旧的有、新来源为空       → REMOVED（默认建议 Keep Existing，避免被空值覆盖）★
   两边都有但值不同         → CHANGED（必须人工看）
   ```
   ★ 这条很重要：Product Info Sheet 经常整段留空，不能让空值把已有数据洗掉。

3. **VBA 只显示 CHANGED + ADDED**，典型 diff 界面：
   ```text
   Model 1003DGY-1        v3 → v4 candidate
   ─────────────────────────────────────────
   [CHANGED] gross_weight     46      →  47.5      ( ) Keep  (•) Use New
   [CHANGED] fabric_color     Dark Gray → Charcoal ( ) Keep  (•) Use New
   [ADDED]   arm_height       —       →  21.5"     ( ) Keep  (•) Use New
   [REMOVED] weight_capacity  300lbs  →  (空)      (•) Keep  ( ) Use New
   ─────────────────────────────────────────
   其余 38 个字段无变化（已折叠）
                          [ 全部 Keep ]  [ 全部 Use New ]  [ 应用 ]
   ```

4. **决策落库**在 `source_records.review_status` + 一张轻量表：
   ```sql
   -- 新增 #25（很小，但审计必需）
   product_field_decisions
     id UUID PK
     product_id UUID FK
     canonical_field_code TEXT
     from_source_record_id UUID
     to_source_record_id UUID
     decision TEXT              -- KEEP_EXISTING / USE_NEW
     old_value TEXT
     new_value TEXT
     decided_by TEXT
     decided_at TIMESTAMPTZ
   ```

**实践建议**：先只做 `fact_hash` 级别（整条 Keep/Use New），
字段级 diff 放 Phase A.2 —— 因为真实场景里 fact_hash 相同的比例应该很高，
先把「无变化的 90% 自动跳过」做出来，收益最大。

---

## #3 自由文本解析 —— 已解决，按 label 字典做

**方案**：

1. **建 `attribute_label_aliases` 表**（把 168 个 label 收进来）：
   ```sql
   -- 新增 #26
   attribute_label_aliases
     id UUID PK
     raw_label TEXT UNIQUE          -- 'seat depth' / 'seat dep' / 'seat depth (in)'
     canonical_field_id UUID FK
     default_unit TEXT              -- 'in' / 'lb'
     active BOOLEAN
   ```
   种子数据直接从统计结果生成：Top 20 label 先做，覆盖 85%。

2. **Parser 流程**（纯确定性，无 AI）：
   ```text
   "Seat Depth: 21.5""
        ↓ 正则 ^(.+?)\s*:\s*(.+)$
   label="Seat Depth"  value="21.5""
        ↓ lower + trim → 查 attribute_label_aliases
   canonical_field = seat_depth, unit = in
        ↓ 数值提取 ^([\d.]+)\s*("|in|inch|lbs?|pounds?)?
   product_attributes(value_number=21.5, unit='in',
                      source_method='PARSER', source_raw_value='Seat Depth: 21.5"')
   ```

3. **兜底**（0.1% 的情况）：
   ```text
   无冒号但含数字 → 试 ^(.+?)\s+([\d.]+\s*["']?)$   （救回 "Arm width 3"" ）
   仍失败         → additional_product_info.unparsed_dimensions[] + batch_issues(PARSE_FAILED, severity=LOW)
   ```

4. **Setup Size 单独 parser**（40 种形态，10 条规则覆盖 96%）：
   ```text
   ^([\d.]+) x ([\d.]+) x ([\d.]+)H$          → W/D/H           (75%)
   ^([\d.]+) Dia x ([\d.]+)H$                 → diameter/H
   ^([\d.]+) x ([\d.]+) x ([\d.]+) ?- ?([\d.]+)H$  → 可调高度范围
   ^(\w[\w ]*): (.+?)(, (\w[\w ]*): (.+))+$   → Set 复合（Table:… , Chair:…）→ 拆到组件
   ```

5. **Feature 1-10 保持原样存**，不解析成属性 —— 因为它们直接原文进 marketplace description。
   唯一例外：`Weight capacity: 300lbs`（1,741 条）值得抽成 `canonical.weight_capacity`。

**验收标准**：拿这 4,938 个产品跑一遍，解析成功率 ≥ 99%，失败清单人工过一遍加 alias。

---

## #6 canonical_fields 治理 —— 一人管理，用「小字典 + 强约束」

**新认知**：真实字典规模很小，不会失控。

```text
Additional Dimension 独立 label   168 个（其中 Top 20 占 85%）
Product Info Sheet 列              144 个
Website Export 内容字段             47 个
ERP Catalog 字段                    59 个
预计 canonical_fields 首版           60-80 条
```

这个量级一个人完全管得住，不需要审批流程。**方案是靠数据库约束替代流程**：

1. **命名规范写成 CHECK 约束**（防止手滑）：
   ```sql
   ALTER TABLE canonical_fields ADD CONSTRAINT ck_field_code_format
     CHECK (field_code ~ '^[a-z][a-z0-9_]*$');
   -- 单位不进名字，统一放 default_unit
   ALTER TABLE canonical_fields ADD CONSTRAINT ck_field_code_no_unit
     CHECK (field_code !~ '_(in|inch|inches|lb|lbs|cm|mm|kg)$');
   ```

2. **别名唯一约束防重复**：
   `attribute_label_aliases.raw_label UNIQUE` —— 你想给同一个概念起第二个名字时，
   插入会直接失败，天然阻止 `seat_width` / `seat_width_inches` 并存。

3. **软删除，不硬删**：
   ```sql
   -- 发现命名错误时
   UPDATE canonical_fields SET active = false, description = description || ' [DEPRECATED → seat_width]'
     WHERE field_code = 'seat_width_inches';
   -- 别名重新指向正确的 field
   UPDATE attribute_label_aliases SET canonical_field_id = <正确的> WHERE ...;
   ```

4. **一个月一次的自检 SQL**（不是流程，是一条查询）：
   ```sql
   -- 找出可能重复的字段
   SELECT a.field_code, b.field_code
   FROM canonical_fields a JOIN canonical_fields b ON a.id < b.id
   WHERE a.active AND b.active
     AND (a.field_code LIKE '%'||split_part(b.field_code,'_',1)||'%'
       OR similarity(a.display_name, b.display_name) > 0.6);

   -- 找出从未被任何 mapping/attribute 使用的字段（可能是建错的）
   SELECT field_code FROM canonical_fields cf
   WHERE active AND NOT EXISTS (SELECT 1 FROM product_attributes WHERE canonical_field_id=cf.id)
     AND NOT EXISTS (SELECT 1 FROM mapping_rules WHERE target_ref=cf.field_code);
   ```

**结论**：难点 #6 从「治理流程问题」降级成「两条 CHECK 约束 + 一条月度查询」。

---

## #8 VBA 安全实现 —— 三层，全部用 Supabase 自带能力

```text
┌─ 第 1 层：只读查询（Workflow 1 校验、查 Product Master、查配置）
│  anon key（可以放进 .xlsm，本来就是公开的）
│  + RLS：anon 角色只能 SELECT，且只能看 active 记录
│  CREATE POLICY anon_read ON product_info_master FOR SELECT TO anon USING (true);
│  （不给 INSERT/UPDATE/DELETE policy = 默认拒绝）
│
├─ 第 2 层：写入（审核决定、batch 操作、Keep/Use New）
│  Supabase Auth 给每个员工发账号（email + password）
│  VBA 启动时登录一次 → 拿 access_token(JWT) + refresh_token
│  → 存在内存变量，不写盘；过期用 refresh_token 换新的
│  所有写请求带 Authorization: Bearer <JWT>
│  RLS 按 auth.uid() / JWT 里的 role claim 判权：
│    CREATE POLICY reviewer_write ON batch_items FOR UPDATE TO authenticated
│      USING (auth.jwt()->>'role' IN ('reviewer','admin'));
│  → .xlsm 泄漏也没用，没有员工自己的密码就写不了
│  → 每一条改动都能追溯到具体账号（updated_by = auth.uid()）
│
└─ 第 3 层：特权操作（批量刷 data_version、跨用户管理、导入 source file）
   Supabase Edge Function（内部持 service_role key，绝不下发）
   函数入口先校验调用者 JWT + role，再执行写死的逻辑
   → 很窄的一两个 endpoint，不是完整 backend
```

**VBA 端要注意的实现细节**：

1. **不要用 `MSXML2.XMLHTTP`**，用 `WinHttp.WinHttpRequest.5.1`（支持 TLS 1.2 和超时控制）。
2. **token 只放模块级变量**，不要写 Sheet、不要写注册表、不要写 ini。
3. **加过期判断**：JWT 默认 1 小时，VBA 里存 `tokenExpiresAt`，请求前判断，
   提前 5 分钟用 refresh_token 静默续期。
4. **登录 UI**：一个简单 UserForm（邮箱 + 密码，密码框 `PasswordChar = "*"`），
   `Workbook_Open` 时弹，或者第一次需要写入时才弹。
5. **anon key 硬编码没问题**，但**一定要确认 RLS 已开启**：
   ```sql
   ALTER TABLE <每一张表> ENABLE ROW LEVEL SECURITY;
   ```
   Supabase 默认不开 RLS，不开的话 anon key 就等于全权限 —— 这是最容易踩的坑。

---

## #9 Marketplace Template —— 已可开工，但要建 parse profile

**方案**：

1. **`template_versions` 增加字段**：
   ```sql
   template_versions
     + parse_profile TEXT      -- WAYFAIR_7ROW / OVSTK_JSON / THD_STEP / GENERIC
     + field_id_row INT        -- Wayfair=1, THD=3（GUID 行）, OVSTK=null
     + requirement_row INT     -- Wayfair=3, OVSTK=null
     + display_name_row INT    -- Wayfair=4, OVSTK=7, THD=10
     + data_type_row INT       -- Wayfair=6
     + default_row INT         -- Wayfair=7
     + valid_values_sheet TEXT -- 'Valid Values' / 'hs' / 'STEPLOV'
   ```
   （`header_row` / `data_start_row` 已有，`CFG_TemplateMap` 里就是 7 / 8）

2. **`marketplace_fields` 主键要含列序号**（因为 Wayfair 字段码重复）：
   ```sql
   marketplace_fields
     + column_index INT
     + column_letter TEXT
     UNIQUE(marketplace_id, marketplace_category_id, field_code, column_index)
   ```

3. **验证规则自动收割**（不用手抄）：
   - Overstock：直接读 `dataValidation` 的 `formula1`
     `AND(LEN($E8)<=4000,LEN($E8)>=128)` → `{"max_length":4000,"min_length":128}`
   - Wayfair：`textLength f1=32767` → `{"max_length":32767}`；
     再从 R5 帮助文本里提「must be less than 64 characters」做交叉校验
   - 下拉列表：Wayfair 读 `Valid Values` sheet 逐列；Overstock 读 veryHidden `hs` sheet
     的 `hidden2..hidden6` 命名区域；THD 读 `STEPLOV`

4. **已填好的模板是最有价值的资产** —— `WFAIR_..._Accent Chair.xlsx` 的 R8、
   `Ovstk_..._Chairs.xlsx` 的 R8-R9 都是真实提交过的成品。
   把它们抽出来存成 `prompt_versions` 的 few-shot examples，
   AI 生成的 title/romance copy 风格才能对得上。

5. **Amazon 暂缓** —— 提供的是 Lexicon 名单不是 template，等真模板。

**建议顺序**：Overstock 先做（结构最规整 + 有 JSON taxonomy + 旧 VBA 的 430 条 mapping
本来就是照 Overstock 写的），Wayfair 第二，Home Depot 第三。

---

## #10 EAV 性能 —— 已确认不是问题，不要做任何优化

实测数据量：

```text
产品数                    4,938
Additional Dimension 值   17,767
预计 product_attributes   ~25,000 行（含 weight_capacity 等）
```

Postgres 处理 2.5 万行 EAV 表 = **毫秒级**。就算未来涨 10 倍到 25 万行，
加上下面这个索引也完全无压力：

```sql
CREATE INDEX idx_pa_product ON product_attributes(product_id);
CREATE INDEX idx_pa_field   ON product_attributes(canonical_field_id);
```

**结论**：难点 #10 撤销。**现在做物化视图就是过度设计。**
真到了慢的那天（大概率永远不会），再加也来得及。

---

# Part 4 — 修订后的落地顺序

```text
Phase A.0  配置迁移（新增，最高优先级）
  旧 VBA CFG_* → Supabase
    CFG_TemplateMap    24 templates + aliases → category_crosswalk / marketplace_categories / template_versions
    CFG_FieldMap      430 rules              → mapping_sets / mapping_rules
    CFG_SelectionRules 47 rules              → selection_rules
    CFG_Defaults/Codes/NMFC                  → mapping_rules(STATIC) / 查表
    CFG_AI_Prompts                           → prompt_versions
  ⇒ 一次性脚本，做完就有了真实种子数据，后面所有开发都有东西可测

Phase A.1  Website Export 导入（Pass 1：广而浅的参考底稿）
  Catalog sheet    → product_info_master（内容层字段）
  Additional Dim   → attribute_label_aliases + product_attributes   ★ 先做 Top 20 label
  Image Link sheet → product_assets
  Bundle sheet     → product_relations（兜底，权威在 A.2）
  ⇒ 一次跑完 4,938 个产品，解析成功率作为验收指标（目标 ≥99%）

Phase A.2  ERP Catalog 导入 + MBS 分类（★ 提前，因为后面全都依赖它）
  Catalog by model  → 物流/成本字段 + Single/Master flag
  Catalog by master → product_relations（权威）+ 组件展开
  ⇒ 计算 mbs_type (M/B/S) + sellable_standalone
  ⇒ 三信号一致性校验（flag / '*' / by-master 头行）
  UPC 多值 split → product_marketplace_identifiers + v_product_upc 视图
  canonical_field_source_priority + 冲突写 batch_issues

Phase A.3  Product Info Sheet 导入（Pass 2：窄而深的完整填写）
  " Homelegance Used Only" sheet（144 列，已扁平化）→ Case A 直接 mapping
  没有该 sheet 的 → Case B（LLM 归一化，此时才第一次用到 AI）
  ★ NEVER_OVERWRITE_WITH_NULL —— 空列不许洗掉 Pass 1 的底稿
  fact_hash diff + Keep/Use New

Phase B    New Arrival Parser（最难，单独排期，依赖 A.2 的 MBS 表）
  collection block 切分 / feature 提升到 block / hero 去重 / 中文批注剥离
  每行 Item No. → 查 MBS → M 展开组件 / S 直入 / B 判 sellable_standalone

Phase C    Workflow 1
  category_crosswalk 解析 → selection_rules 匹配 → 覆盖度校验 → batch_items

Phase D    Workflow 2（Overstock 先行）
  template parse profile → marketplace_fields + allowed_values + validation_config
  description HTML 模板拼装（AI 只填 1 段）
  numeric_guard QA → 人工审核 → 导出
```

---

# Part 5 — 表数量修订

```text
context.md 原定           21 张
本文新增                   5 张
──────────────────────────────
#22 canonical_field_source_priority   多源同字段优先级 / 冲突策略
#23 product_marketplace_identifiers   每 marketplace 的 UPC/GTIN/ASIN/SKU
#24 category_crosswalk                四套 taxonomy 对齐 + 别名
#25 product_field_decisions           字段级 Keep/Use New 审计
#26 attribute_label_aliases           168 个自由文本 label → canonical field
──────────────────────────────
合计                      26 张
```

5 张全部是「小表 + 纯配置」，没有一张增加 workflow 复杂度，
而且每一张都对应参考文件里的**实际存在的现象**，不是预防性设计。

另外只加 4 个列，不加表：

```sql
product_info_master
  + mbs_type TEXT                              -- 'M'/'B'/'S'，parser 推导
  + sellable_standalone BOOLEAN DEFAULT true   -- (n/N) 前缀命中则 false
  + upc_code_primary TEXT                      -- 原 upc_code 改名，HMLG 口径
marketplaces
  + sku_prefix TEXT                            -- '194S' / '20S'
```

加一个视图（给 VBA 用，让它看到的还是扁平表）：

```sql
v_product_upc    -- model_number | upc_hmlg | upc_ovstk | upc_amzlex | upc_wmdv | upc_wfair
```

`context.md` §31「暂时不需要的表」清单**依然全部有效**，不用动。

---

# Part 6 — 还缺什么

```text
□ Amazon 真正的 new item setup template（现有的是 Lexicon 名单）
□ 第二份 Product Info Sheet（不同工厂/不同格式的，用来验证 Case B 的 LLM 路径）
□ 同一 model 两个时间点的 Product Info（用来验证 #2 的 diff 逻辑）
□ Wayfair_LA 与 Wayfair 的差异说明（SKU 前缀不同？taxonomy 不同？）
□ Overstock 的 blank template（现有的是已填好的提交件，CFG_TemplateMap 里
  引用的 OVSTK_Blank_*.xlsx 系列没有在参考文件夹里）
```

前两项不阻塞 Phase A，可以后补。
最后一项如果有，Phase D 可以立刻开工。
