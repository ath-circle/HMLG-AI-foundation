# Context v3 — Wayfair 优先 · 通用化 · 部署前定稿

> 本文取代 v2 addendum 里所有以 Overstock / 旧 VBA 为依据的结论。
> 所有数字来自对 **6 个真实 Wayfair 模板**的全量解析。

---

# 0. 先纠正我自己

v2 里有两个结论是**从旧 VBA（Overstock）推出来的，对 Wayfair 不成立**：

| v2 的说法 | 实际情况 | 影响 |
|---|---|---|
| 「AI 只有 2 个字段」 | Overstock 是 2 个；**Wayfair 是 7 个**（productName + romanceCopy + genericFeatures ×5） | AI 面积和 QA 设计要重做 |
| 「430 条 mapping 可直接迁移」 | 那 430 条**全部是 Overstock 的**，且 Overstock 是四家里结构最简单的 | 不能作为 Wayfair 的起点 |

**旧 VBA 从今往后只保留两个用途**：

```text
✓ CFG_SelectionRules 的 47 条选品规则 —— 这是真实业务规则，与平台无关的部分可复用
✓ mapping 行的「列结构」可以参考（来源/目标/转换/缺失处理这套字段划分是对的）
✗ 其余全部作废，一切以 Wayfair 模板实测为准
```

---

# 1. Wayfair 实测（新的设计依据）

解析了 6 个真实模板：

```text
Wayfair    54 - Accent Chairs           134 列
Wayfair   306 - Sectionals              148 列
Wayfair   304 - Living Room Sets        167 列
Wayfair_LA 168 - Dining Chairs          115 列
Wayfair_LA  14 - Nightstands            125 列
Wayfair    1074 - Kids Beds             156 列
```

## 1.1 通用字段 vs 分类字段（这是最关键的一组数字）

```text
6 个模板全部都有的字段            61 个
任意两个模板的重合度 (Jaccard)    24% – 35%
每个模板的分类专属字段            54 – 106 个
```

也就是说：

```text
Effective Fields
=  61 个 Wayfair 通用字段
+  54~106 个该 category 专属字段
```

> **两层继承（marketplace common → category）不是「设计得优雅」，是被数据逼出来的。**
> 如果每个 category 复制一整套，光 Wayfair 一家就要维护 6 × 140 ≈ 840 条重复规则。

## 1.2 Wayfair_LA 不是新平台

`Wayfair_LA` 的字段码和 Wayfair 完全一致（LA Dining Chair ∩ Accent Chair = 62，
和 Wayfair 内部两两之间的 61~63 是同一水平）。

```text
Wayfair_LA = 同一套字段 schema，不同的账号 / SKU 前缀 / 可能不同的价格
→ 建成 marketplaces 里的一条独立记录，但共用同一套 marketplace_fields
→ 用 marketplaces.parent_marketplace_id 表达
```

## 1.3 Accent Chair 的字段构成

```text
Attributes                71   ← 一大半是产品规格
Media                     18
Fulfillment Information   11
Variants                   8
Basic Information          8
Marketing Information      6
Pricing                    4
Carton Details             4
Compliance                 4
```

必填等级（**四级，不是布尔**）：

```text
Required      56
Recommended   38
Conditional   25
Additional    15
```

数据类型：

```text
Select                39
Text                  27
Number                19
Yes or No             12
Whole Number           4
多选（分号分隔）       ~30   ← 长得吓人的封闭列表
```

> **69 / 134 个字段（约 52%）是受控词表**。
> 这直接决定了必须有一张「值级映射表」，见 §3.3。

## 1.4 字段码会重复

```text
featureDescription::genericFeatures            × 5
media::imageValue                              × 5
media::documentValue / documentType            × 3
media::legalDocumentType / regionType          × 3
variantGrouping::variantGrouping               × 3
variantGrouping::variantAttributeNameOnSite    × 3
```

→ `marketplace_fields` 的唯一键必须是 `(marketplace, category, field_code, instance_no)`。

## 1.5 一个产品要写进多个 sheet

```text
54 - Accent Chairs      PRIMARY          表头 1-7 行，数据从第 8 行     每个产品 1 行
Additional Cartons      CHILD_REPEATING  表头 1-6 行，数据从第 7 行     每个产品 N 行
Additional Images       CHILD_REPEATING  同上                          每个产品 N 行（≤20）
Additional Videos       CHILD_REPEATING  同上
Additional Documents    CHILD_REPEATING  同上
Additional Chemicals    CHILD_REPEATING  同上
Valid Values            REFERENCE        902 行，一列一个字段的合法值
Instructions            IGNORE
WAYFAIR_USE_ONLY        IGNORE（隐藏）
```

子 sheet 靠 `core::supplierPartNumber` 连回主行，
而且**主 sheet 和子 sheet 的 data_start_row 不一样（8 vs 7）**。

---

# 2. 回答：版本化规则全部按 Marketplace 隔离

> 「所有表格都是需要每个 marketplaces 有不一样的内容。」

**确认：5 张规则表全部改成 `marketplace_id NOT NULL`，没有跨平台共享的规则。**

```sql
selection_rules     marketplace_id UUID NOT NULL
mapping_sets        marketplace_id UUID NOT NULL
mapping_rules       -- 通过 mapping_set_id 继承，本身不需要
prompt_versions     marketplace_id UUID NOT NULL
template_versions   marketplace_id UUID NOT NULL
marketplace_fields  marketplace_id UUID NOT NULL
```

## 2.1 隔离之后靠什么复用：三层，全部在同一个 marketplace 内

```text
WF_COMMON  v1                         ← 61 个通用字段的规则
   │
   ├── WF_ACCENT_CHAIR  v1            ← +73 个分类字段
   ├── WF_SECTIONAL     v1            ← +87
   ├── WF_KIDS_BED      v1            ← +95
   └── ...

Effective Mapping = 父(common) + 子(category) + 子覆盖父
```

跨平台**不共享任何规则**，但共享下面这些：

```text
✓ canonical_fields          产品事实的内部词汇（Product Facts normalize once）
✓ product_attributes        产品事实本身
✓ attribute_label_aliases   解析字典
✓ transform_registry        转换函数（PARSE_INCH / TITLE_CASE / DIMENSION_STRING …）
                            —— 这是代码，不是数据，按平台复制毫无意义
```

## 2.2 新增一张小表：`transform_registry`

```sql
transform_registry
  transform_code TEXT PK        -- PARSE_INCH / TITLE_CASE / DIMENSION_STRING / WF_VARIANT_TYPE
  description TEXT
  input_type TEXT
  output_type TEXT
  config_schema JSONB           -- 这个转换接受哪些参数
  active BOOLEAN
```

作用是**防止 mapping_rules.transform_code 写错字**——现在它是个自由文本，
写错了要等跑批才发现。加一个外键约束就能在配置阶段挡住。

---

# 3. 回答：结构要不要改

> 「几千个 SKU 能这样吗？还是要改结构？」

分三个子问题回答。

## 3.1 SKU 数量 —— **不用改，EAV 保留**

```text
现状        4,938 个产品
每个产品     15 – 25 个 canonical attributes
product_attributes 行数   约 75,000 – 125,000

即使涨到 50,000 个 SKU     约 750,000 – 1,250,000 行
```

Postgres 处理百万行 EAV 是常规负载。加两个索引就够：

```sql
CREATE INDEX idx_pa_product ON product_attributes(product_id);
CREATE INDEX idx_pa_field_num ON product_attributes(canonical_field_id, value_number)
  WHERE value_number IS NOT NULL;
CREATE INDEX idx_pa_field_txt ON product_attributes(canonical_field_id, value_text)
  WHERE value_text IS NOT NULL;
```

### 但加一层读缓存（推荐，不是必须）

Workflow 2 每个产品要读 20+ 个属性去拼 140 个字段，EAV 要 join 很多次。
加一个 1:1 的扁平缓存，写入仍走 EAV：

```sql
product_attributes_flat
  product_id UUID PK REFERENCES product_info_master(id) ON DELETE CASCADE
  attrs JSONB NOT NULL DEFAULT '{}'   -- {"seat_depth":{"v":21.5,"u":"in"}, "swivel":{"v":true}}
  refreshed_at TIMESTAMPTZ
```

由 `product_attributes` 的 trigger 维护。

```text
写入路径   Parser → product_attributes（有 provenance / confidence / review_status）
读取路径   Workflow 2 → product_attributes_flat（一次查询拿全部）
```

这样既保留了字段级审计，又让生成阶段只查一行。

## 3.2 每个 Marketplace 模板大结构不同 —— **要改，但改的是 Template 层，不是 Product 层**

这正是分层的价值：**模板结构再怎么不同，都不该影响 `product_attributes`。**

需要新增一张表：

```sql
-- 新增 #27
template_sheets
  id UUID PK
  template_version_id UUID FK
  sheet_name TEXT
  sheet_role TEXT          -- PRIMARY / CHILD_REPEATING / REFERENCE / IGNORE
  cardinality TEXT         -- ONE_PER_ITEM / MANY_PER_ITEM
  link_field_code TEXT     -- 子 sheet 靠哪个字段连回主行
  header_row INT
  data_start_row INT       -- Wayfair 主 sheet=8，子 sheet=7
  max_rows INT             -- Additional Images ≤ 20
  sequence_no INT
```

`batch_field_values` 相应增加三列：

```sql
batch_field_values
  + template_sheet_id UUID NULL    -- 这个值要写进哪个 sheet
  + row_index INT DEFAULT 0        -- 子 sheet 的第几行（主 sheet 恒为 0）
  + field_instance INT DEFAULT 1   -- 处理重复字段码
  UNIQUE(batch_item_id, marketplace_field_id, row_index)
```

有了这三列，「一个产品 3 个 carton + 8 张图」就能表达成
主 sheet 1 行 + Additional Cartons 3 行 + Additional Images 8 行，
导出时直接按 `(template_sheet_id, row_index, column_index)` 排成矩形。

## 3.3 同一 Marketplace 不同 Category 字段不同 —— **现有设计够用，但缺一张关键表**

字段层面已经解决（`marketplace_fields.marketplace_category_id` + mapping 两层继承）。

**真正缺的是「值级映射」。**

Wayfair Accent Chair 有 **69 个受控词表字段**，每一个都需要
「我们的写法 → Wayfair 允许的写法」的对照：

```text
canonical.arm_style      = "TRACK ARMS"          → Wayfair Arm Type      = "Track Arms"
canonical.leg_material   = "RUBBER WOOD"         → Wayfair Wood Species  = "Rubberwood"
canonical.fabric_type    = "Velvet"              → Wayfair Upholstery    = "Velvet"
canonical.cleaning_code  = "S"                   → Wayfair Care          = "Professional / Dry Clean Only"
canonical.country        = "VN-Vietnam"          → Wayfair Country       = "Vietnam"
canonical.fabric_content = "100% polyester"      → Wayfair Fabric        = "Polyester"
```

没有这张表，这 69 个字段要么靠 AI 猜（**绝对不行**），要么全部人工填。

```sql
-- 新增 #28
value_mappings
  id UUID PK
  mapping_set_id UUID FK          -- 归属版本化 mapping set，跟着一起版本化
  canonical_field_id UUID NULL
  marketplace_field_id UUID NULL

  match_type TEXT                 -- EXACT / NORMALIZED / CONTAINS / REGEX / RANGE / FALLBACK
  source_value TEXT               -- 我们的值
  target_value TEXT               -- 平台合法值（必须在 marketplace_fields.allowed_values 内）

  priority INT
  notes TEXT
  active BOOLEAN
```

**铁律**（写进 Workflow 2 的执行逻辑，不是靠自觉）：

```text
查不到映射
    ↓
batch_issues(VALUE_UNMAPPED, severity=BLOCKING)
    ↓
人工补一行 value_mappings
    ↓
重跑该字段

绝不允许：查不到 → 让 AI 猜一个合法值
```

好消息是这张表**填一次就长期有用**：`fabric_type` 的 20 种写法映射完，
所有沙发椅子共用；`allowed_values` 已经能从 Wayfair 的 `Valid Values` sheet（902 行）自动抽出来，
所以人工要做的只是「把我们的写法连到列表里的某一项」，是选择题不是填空题。

## 3.4 其他必须改的列

```sql
marketplace_fields
  + field_instance INT DEFAULT 1
  + requirement_level TEXT        -- Required/Recommended/Conditional/Additional（四级）
  - required BOOLEAN              -- 删掉，布尔不够用
  + field_group TEXT              -- Attributes/Media/Variants/Pricing/...
  + is_multi_select BOOLEAN DEFAULT false
  + multi_delimiter TEXT DEFAULT ';'
  + column_index INT
  UNIQUE(marketplace_id, marketplace_category_id, field_code, field_instance)

marketplaces
  + parent_marketplace_id UUID NULL   -- Wayfair_LA → Wayfair，共用字段 schema
  + sku_prefix TEXT                   -- '20S' / '194S'

product_info_master
  + variant_group_key TEXT            -- = HOMELEGANCE ITEM#（4208），变体分组用
```

### 变体分组不需要新表

Wayfair 的 8 个 Variants 字段可以完全用现有 `mapping_rules` 表达：

```text
variantGrouping::groupReferenceId       ← COMPUTED: sku_prefix + variant_group_key   → "20S4208"
variantGrouping::variantType            ← COMPUTED: WF_VARIANT_TYPE（组内选一个 Primary）
variantGrouping::variantGrouping#1      ← STATIC:   "Upholstery Material"
variantAttributeNameOnSite#1            ← CANONICAL: fabric_color → value_mappings   → "Black Leather"
```

`variant_group_key` 就是 Product Info Sheet 里的 `HOMELEGANCE ITEM#`
（4208BLK-1 / 4208BUE-1 / 4208CAM-1 … 的 HOMELEGANCE ITEM# 都是 4208），
实测和 Wayfair 样例里的 `groupReferenceId = 20S4208` 完全吻合。

---

# 4. 回答：Product Info Sheet 的 144 列都进「产品事实」吗

**不是。分四个去向，其中一类必须隔离。**

```text
① product_info_master 的列          约 25 列
   MODEL / DESCRIPTION / HOMELEGANCE ITEM# / FACTORY ITEM# / PORT OF ORIGIN /
   COLLECTION NAME / TYPE / SETUP SIZE / CBF / NET·GROSS WEIGHT / CASE PACK /
   PRODUCT PACKING / PACKING STANDARD / CARTON BURST STRENGTH …

② product_attributes（分类专属规格）   约 60–80 列
   SEAT LENGTH·DEPTH·HEIGHT / ARM HEIGHT / LEG HEIGHT / DOORWAY WIDTH /
   WEIGHT CAPACITY / 各种 RECLINER·SECTIONAL·STORAGE 专属字段 …
   → 具体多少列取决于品类：Accent Chair 只填 30 多列，Recliner 能填 80 多列

③ additional_product_info（补充上下文，可给 AI 看）   约 20 列
   SEAT CONSTRUCTION / BACK CONSTRUCTION / FOAM DENSITY / S-SPRING GAUGE /
   PILLOW INSIDE MATERIAL / WOOD FRAME MATERIAL / LOADING PLAN / REMARK …

④ internal_only —— ★ 必须隔离，绝不能进 AI prompt、绝不能导出   约 15 列
   MAIN FABRIC PRICE (RMB/METER)
   SIDE&BACK FABRIC PRICE (RMB/METER)
   PILLOW FABRIC PRICE (RMB/METER)
   FABRIC SUPPLIER
   FACTORY ID / FACTORY ITEM#
   "Leather: Average USD0.7-0.8/sqf"  "PVC: Average USD2.00-2.10/meter"
```

样本文件里第 ④ 类是**真实存在**的（4208 那份里就有面料单价和供应商名）。
如果不隔离，AI 在写 Wayfair 文案时会看到工厂报价，一旦被写进商品描述就是事故。

**做法**：把 `additional_product_info` 拆成两个字段，物理隔离好过靠约定。

```sql
product_info_master
  additional_product_info JSONB DEFAULT '{}'    -- 可给 AI / 可参与导出
  internal_only_info      JSONB DEFAULT '{}'    -- 成本 / 供应商 / 工厂
```

并在 RLS 上再加一道：

```sql
-- 只有 admin 角色能读 internal_only_info
-- 普通 reviewer 用的视图里直接不含这一列
CREATE VIEW v_product_for_review AS
  SELECT id, model_number, description, /* ... 不含 internal_only_info */
  FROM product_info_master;
```

组装 AI prompt 的 RPC **只读 `v_product_for_review`**，从物理上保证 AI 看不到成本。

---

# 5. 回答：多员工同时登录，加个账号码行不行

> 「VBA 最后会分发给几个员工，他们可能同时登录使用，是不是能简单添加一个账号码就行？」

## 5.1 身份：两个方案

```text
方案 A —— 只加一个「员工代码」输入框
  共享一个 anon key，VBA 里让员工填 "ELAINE" / "CAROL"，写进 updated_by
  ✓ 半小时能做完
  ✗ 数据库层面所有人是同一个身份，RLS 无法区分权限
  ✗ 员工代码可以随便填，审计不可信
  ✗ 一个 key 泄漏 = 全员权限泄漏

方案 B —— Supabase Auth，每人一个账号      ★ 推荐
  你在 Supabase 后台手动建 5–10 个账号（几分钟，不用邮件验证）
  VBA 第一次需要写入时弹登录框，token 存内存变量
  RLS 用 auth.uid() 判权，可以设 reviewer / admin 角色
  ✓ 审计真实，改动能追到人
  ✓ .xlsm 泄漏也没用，没有个人密码就写不了
  ✗ VBA 要多写约 150 行（登录 + token 刷新 + 请求封装），但一次写好全局复用
```

**建议走 B。** 那 150 行是一次性成本，而 A 的问题会在第一次「谁把这条数据改错了」时爆发。

## 5.2 并发才是更需要设计的部分

几个人同时用，真正会出事的不是登录，是**两个人同时改同一条数据**。三层防护：

```sql
-- ① 批次级：一个批次一个负责人，从源头避免撞车
batches
  + assigned_to UUID NULL
  + assigned_at TIMESTAMPTZ

-- ② 行级软锁：认领后 15 分钟内别人只读
batch_items
  + locked_by UUID NULL
  + locked_at TIMESTAMPTZ NULL
-- 判定：locked_by IS NULL OR locked_at < now() - interval '15 minutes'

-- ③ 字段级乐观锁：提交时带上读到的 updated_at
--    不匹配 → 返回 409，让 VBA 提示「这条已被 XXX 修改，请刷新」
```

实际使用中，几个员工基本是**各跑各的批次**，所以 ① 就能挡掉 95% 的冲突，
② ③ 是兜底。不需要做复杂的实时协同。

---

# 6. 回答：API 逻辑行得通吗

**行得通，但有一个前提：不要让 VBA 去查表。**

## 6.1 错误做法（会很痛苦）

```text
VBA → GET /product_info_master?model_number=eq.XXX
    → GET /product_attributes?product_id=eq.YYY
    → GET /marketplace_fields?...
    → GET /mapping_rules?...
    → 在 VBA 里做继承计算、优先级裁决、值映射
```

200 个产品 × 140 个字段 = 几千次往返，而且把复杂逻辑放进了最不适合的语言里。

## 6.2 正确做法：VBA 只调用 RPC，一次拿一个完整工作包

Supabase 的 PostgREST 支持 `POST /rpc/函数名`，函数就是普通的 Postgres 函数。

```text
Workflow 0
  wf0_ingest_file(payload)            → source_file_id
  wf0_get_diff(source_file_id)        → 字段级差异清单（只返回变了的）
  wf0_apply_decisions(decisions)      → 应用 Keep / Use New

Workflow 1
  wf1_create_batch(mp_code, file_id)  → batch_id（内部自动锁 config_snapshot）
  wf1_get_review(batch_id)            → 选品清单 + 阻塞原因，一次给全
  wf1_submit_review(batch_id, json)   → 批量写回决定

Workflow 2
  wf2_get_worksheet(batch_id)         → 每个 item 每个字段的系统值 / AI 值 / 待审状态
  wf2_submit_review(batch_id, json)   → 批量写回人工覆盖
  wf2_get_export(batch_id)            → ★ 按 template_sheets 排好的二维矩形
```

**关键是最后一个**。它返回的不是表数据，而是「可以直接贴进 Excel 的矩形」：

```json
{
  "sheets": [
    { "sheet_name": "54 - Accent Chairs", "data_start_row": 8,
      "rows": [["20S4208BLK-1","","Homelegance","20S4208BLK-1","194840391173", ...]] },
    { "sheet_name": "Additional Cartons", "data_start_row": 7,
      "rows": [["20S4208BLK-1","51.25","19.25","31.5","29.25"]] },
    { "sheet_name": "Additional Images", "data_start_row": 7,
      "rows": [["20S4208BLK-1","https://..."], ["20S4208BLK-1","https://..."]] }
  ]
}
```

VBA 端就是一句话：

```vb
ws.Range(ws.Cells(startRow, 1), ws.Cells(startRow + UBound(arr, 1), UBound(arr, 2))).Value = arr
```

### 一次跑批的往返次数

```text
200 个产品的完整 Workflow 1 + 2
≈ 8 – 12 次 HTTP 调用
（不是几千次）
```

## 6.3 三条实现要点

```text
① RPC 用 SECURITY INVOKER，让 RLS 继续生效
   （只有极少数必须提权的才用 SECURITY DEFINER，且函数内自己校验角色）

② 大结果分页
   PostgREST 默认有行数上限，wf2_get_worksheet 对 200 个 item × 140 字段
   = 28,000 行，要么分页要么直接返回聚合好的 JSONB（推荐后者）

③ VBA 的 JSON 处理分两种走法
   审核类（结构复杂）  → 返回 JSON，用 VBA-JSON (JsonConverter.bas, MIT 免费)
   导出类（就是矩形）  → 直接返回 TSV 文本，VBA 两次 Split 变二维数组
                        比解析 JSON 快一个数量级，代码也短得多
```

## 6.4 会不会撞到限制

```text
Supabase 免费 / Pro 版的 PostgREST
  单次响应大小        Pro 版足够，注意 wf2_get_worksheet 要聚合不要展开
  请求超时            默认 60s，跑批类操作要改成「提交 → 轮询状态」而不是同步等
  并发连接            几个员工完全不是问题

需要注意的只有一处：
  AI 生成是慢操作（200 个产品 × 7 个字段）
  → 不要在一个 HTTP 请求里同步跑完
  → 设计成 wf2_start_generation(batch_id) 立即返回，
    VBA 轮询 wf2_get_progress(batch_id)
```

---

# 7. 修订后的表清单

```text
v2 结束时                 26 张
本文新增                   3 张
本文删除                   0 张
────────────────────────────────
#27 template_sheets        一个模板的多 sheet 结构（Wayfair 有 6 个）
#28 value_mappings         值级映射（69/134 个受控词表字段靠它）
#29 transform_registry     转换函数注册表（防止 transform_code 写错）
────────────────────────────────
合计                      29 张
```

外加这些列变更：

```text
marketplace_fields   + field_instance / requirement_level(四级) / field_group
                     + is_multi_select / multi_delimiter / column_index
                     - required BOOLEAN（删）
marketplaces         + parent_marketplace_id / sku_prefix
product_info_master  + variant_group_key
                     + internal_only_info JSONB（与 additional_product_info 分离）
batch_field_values   + template_sheet_id / row_index / field_instance
batches              + assigned_to / assigned_at
batch_items          + locked_by / locked_at
所有规则表            marketplace_id 改为 NOT NULL

可选（推荐）
product_attributes_flat   读缓存，trigger 维护
```

---

# 8. Wayfair 优先的落地顺序

```text
A.0  字典 + 规则骨架（不含内容）
     canonical_fields / attribute_label_aliases / category_crosswalk
     transform_registry / marketplaces(WFAIR + WFAIR_LA)
     ⇒ 不依赖任何产品数据，可以立刻建

A.1  Website Export 打底          4,938 个产品
A.2  ERP Catalog + MBS 分类       M/B/S + UPC 拆分 + variant_group_key
A.3  Product Info Sheets 补全     144 列四路分流 + internal_only 隔离

W.1  Wayfair 模板解析             ★ 从这里开始 Wayfair 专属
     6 个模板 → template_versions + template_sheets
     134~167 列 → marketplace_fields（带 instance / 四级必填 / 多选）
     Valid Values 902 行 → allowed_values
     ⇒ 产出：61 个通用字段 + 每个 category 的专属字段清单

W.2  Wayfair 映射（先做 Accent Chair 一个 category 打通）
     WF_COMMON v1        61 条
     WF_ACCENT_CHAIR v1  73 条
     value_mappings      先填 Accent Chair 用到的受控词表
     ⇒ 验收：一个真实产品能完整生成 134 列，零 VALUE_UNMAPPED

W.3  Wayfair AI（7 个字段）
     productName / romanceCopy / genericFeatures ×5
     numeric_guard + 禁用词 + 长度校验
     用现有已提交模板的真实内容做 few-shot

B    New Arrival Parser
C    Workflow 1（选品）
D    Workflow 2 全流程 + 导出（多 sheet 矩形）

E    第二个平台（Overstock / HD / Amazon）
     ⇒ 此时验证「换平台只需要加 records 不需要改 schema」
```

> 先把 **Wayfair × Accent Chair** 这一条竖着打通，
> 比横着把四个平台的表都建起来有价值得多——
> 它会暴露所有真实问题，而且打通之后第二个 category 只是填数据。

---

# 9. 还缺的输入

```text
□ Wayfair 的 blank template（现有 6 份都是已填好的提交件，可以用，但空白版更干净）
□ Wayfair 每个 category 的 taxonomy ID 对照（54 / 306 / 304 / 168 / 14 / 1074 已知，
  但需要确认和内部 category 的对应关系）
□ Wayfair_LA 与 Wayfair 的实际差异说明（SKU 前缀？价格？还是只是不同账号）
□ Wayfair 的 Brand 取值（Valid Values 里有 "Homelegance"，确认 LA 是否用别的）
```
