# Homelegance Supabase Product & Marketplace Automation — Full Context

## 1. Project Goal

Homelegance 正在把现有以 Excel/VBA 为主的 Marketplace New Listing 流程升级为：

> **VBA Human Interface + Supabase Central Data/Configuration Layer + LLM API**

目标不是替换 ERP，也不是把所有逻辑搬到一个复杂 web backend。

核心目标是：

```text
多个不同 Source Files
        ↓
统一 Product / Canonical Data
        ↓
Marketplace-specific Rules / Mapping / Prompt
        ↓
Human Review
        ↓
Marketplace Excel Template
```

目前主要 Marketplace：

```text
Wayfair
Overstock / Bed Bath & Beyond
Amazon
Home Depot
```

未来可以增加其他 Marketplace。

每个 Marketplace：

* 有不同 taxonomy/category
* 不同 fields
* 不同 required fields
* 不同 accepted values
* 不同 Excel template
* 不同 content conventions
* 甚至同一个 Marketplace 不同 category 也有不同 specific fields

因此：

> **Product Facts 应共享，但 Marketplace Representation 必须分开。**

---

# 2. Core System Responsibilities

```text
ERP
= Official enterprise product source

Supabase
= AI / E-commerce operational DB
  + mapping
  + configuration
  + versions
  + batch state

VBA
= Human UI
  + file selection
  + review/edit
  + Excel template export

LLM API
= Unstructured extraction
  + marketplace content generation

Airtable
= Future optional vendor/human portal

n8n
= Future optional orchestration
```

目前不需要：

```text
Custom FastAPI backend
Complex React internal app
Large workflow engine
40+ table configuration platform
```

---

# 3. Workflow Architecture

系统目前正式分为：

```text
WORKFLOW 0
Data / Configuration Onboarding

WORKFLOW 1
New Arrival Validation + Selection

WORKFLOW 2
AI Content + Mapping + Excel Export
```

---

# 4. Workflow 0 — Source / Configuration Onboarding

Workflow 0 负责把后续 Workflow 所依赖的数据导入 Supabase。

目前 Workflow 0 会处理四类输入：

```text
A. Product Info Sheets
B. Catalog by Model
C. Catalog by Master
D. Marketplace Templates
```

未来也可以增加其他 source type。

---

## 4.1 Product Info Workflow 0

用户在 VBA：

```text
Select Product Info Folder
```

folder 里可能有很多 Product Info workbooks。

VBA / Workflow 首先判断：

```text
这个文件是否是已知结构？
```

### Case A — Known Structured Format

例如目前部分 Product Info Workbook 已经有：

```text
Homelegance Used Only
```

标准化 sheet。

那么：

```text
Excel
↓
Known Source Profile
↓
Source Mapping
↓
Canonical/Product Master
```

不需要 LLM。

---

### Case B — Unknown / Semi-structured Workbook

如果 Excel 格式不同：

```text
Excel
↓
LLM API
↓
Normalize into expected structure
↓
Human Review
```

LLM只能：

> Extract / reorganize existing information.

不能：

> Invent missing product facts.

---

## 4.2 Human Confirm Existing vs New

Workflow 0 解析完后，在 VBA 显示：

```text
Model 1003DGY-1

Supabase Existing Version:
v3

New Source:
v4 candidate

[ Keep Existing ]
[ Use New ]
```

最好做到 **record/model level**，而不是整个 workbook level。

如果：

```text
Keep Existing
```

则：

* 新 source record 保留
* Product Master 不更新

如果：

```text
Use New
```

则：

* 更新 Product Master
* `data_version + 1`
* 保留原始 source record 供 audit

---

# 5. Product Master Versioning Principle

为了避免 Product tables 变复杂：

> `product_info_master` 只保存当前认可状态。

不需要在 Product Master 里面保留：

```text
1003DGY-1 v1
1003DGY-1 v2
1003DGY-1 v3
```

三条完整产品记录。

历史来源保存在：

```text
source_records
```

所以：

```text
source_records
= source/version history

product_info_master
= current approved product state
```

当新资料被 Human Approve：

```text
product_info_master.data_version
3 → 4
```

过去 Batch 使用的 Product Data 则通过：

```text
batch_items.product_master_version
batch_field_values.source_facts
```

保存当时 snapshot/provenance。

---

# 6. Current Product Information Sources

目前真实 ERP Catalog 已经包含大量字段，例如：

```text
Model
Description
Long Description
Categories
UPC Code

Piece(s)/carton
Setup Size
Carton Dimension
CBF
Gross Weight
Net Weight
PCS
Freight Type

Collection Name

Feature 1
...
Feature 10

Additional Dimension 1
...
Additional Dimension 10

Fabric Color
Fabric Content
Fabric Cleaning Code
Fabric Type

Country of Origin

Unit Price
Promo Price
Promo Expire On
Oversea Direct Price

Availability
Confirmed
Estimated

URL
```

Product Info Sheets 则包含更多产品资料，例如：

```text
MODEL
DESCRIPTION

HOMELEGANCE ITEM#
FACTORY ITEM#
FACTORY ID
PORT OF ORIGIN

PRODUCT STYLE
COLLECTION NAME
TYPE

BACK STYLE
ARM STYLE

SETUP SIZE
OVERALL CARTON DIMENSION
CBF

NET WEIGHT
GROSS WEIGHT

PRODUCT PACKING
PACKING MATERIAL
PACKING STANDARD
CARTON BURST STRENGTH

WEIGHT CAPACITY

LEG MATERIAL
FRAME MATERIAL

SEAT CONSTRUCTION
BACK CONSTRUCTION

COVER MATERIAL
FABRIC CONTENT
FABRIC COLOR
CLEANING CODE

Recliner / Mechanism fields
Sectional fields
Storage fields
etc.
```

因此 Product Data 不应该全部依赖 AI Extraction。

优先级是：

```text
Direct Structured Data
        ↓
Deterministic Parser
        ↓
Relationship Resolution
        ↓
Controlled LLM Extraction
        ↓
Human / Supplier Input
```

---

# 7. Product Information Storage Principle

产品资料分成三层。

## Layer A — `product_info_master`

通用、稳定、经常使用的 Product Facts。

## Layer B — `product_attributes`

Category-specific / flexible canonical facts。

## Layer C — `additional_product_info JSONB`

当前没有正式 canonical field，但未来 Agent 可能有价值的信息。

---

# 8. Product Info Master vs Product Attributes

例如 Accent Chair：

```text
model
UPC
collection
gross weight
country
fabric color
```

适合 Product Master。

而：

```text
seat_depth
seat_height
back_height
arm_height
swivel
weight_capacity
```

适合：

```text
product_attributes
```

Bed 又可以有：

```text
bed_size
headboard_height
slat_count
foundation_required
```

Dining Table：

```text
table_shape
leaf_count
seating_capacity
```

因此不需要在 Product Master 创建几百个 nullable columns。

---

# 9. `additional_product_info`

Product Info Sheet 中可能存在：

```text
supplier notes
construction details
special care notes
testing information
additional technical comments
uncommon specifications
other information not yet mapped
```

这些信息目前：

* ERP 不一定有字段
* Marketplace 暂时没使用
* 但 Agent 未来可能需要

可以保存在：

```text
additional_product_info JSONB
```

Example:

```json
{
  "construction_notes": {
    "seat_support": "pocket coil",
    "base_detail": "metal swivel base"
  },
  "supplier_notes": "...",
  "care_information": "...",
  "testing_information": {},
  "other_unmapped_product_info": {}
}
```

但原则是：

> JSONB 是 supplemental context，不是 structured data 的替代品。

例如：

```text
Seat Depth = 21.5"
```

不能只存在 JSONB。

应该进入：

```text
product_attributes.seat_depth
```

---

# 10. Canonical Product Language

系统需要 Homelegance 自己的统一 Product Vocabulary。

例如：

```text
canonical.seat_depth
```

Marketplace 可以叫：

```text
Wayfair:
Seat Depth

Amazon:
Seat Depth Front to Back

Overstock:
Seat Depth (inches)
```

但内部永远：

```text
seat_depth
```

所以 Marketplace naming 不改变 Product Master。

---

# 11. Category Attribute Schema

为了防止 `product_attributes` 变成杂乱的大表，需要：

```text
category_attribute_rules
```

它定义：

> 某种 Homelegance product/category 应该有哪些 canonical attributes。

例如：

```text
Accent Chair
├ seat_width       REQUIRED
├ seat_depth       REQUIRED
├ seat_height      REQUIRED
├ arm_height       OPTIONAL
├ swivel           OPTIONAL
└ weight_capacity  EXPECTED
```

Bed：

```text
Bed
├ bed_size
├ headboard_height
├ slat_count
└ foundation_required
```

注意：

> 这里定义的是 Homelegance internal product data standard。

它不等于：

> Wayfair required fields。

Marketplace requirement 属于另外一层。

---

# 12. Product Relationship

ERP Catalog by Master / Bundle 存在：

```text
Master Product
↓
Component Models
```

例如：

```text
1303K-1CK*
├ 1303K-1 × 1
├ 1303K-2 × 1
└ 1303K-3CK × 1
```

因此使用：

```text
product_relations
```

而不是把：

```text
component1
component2
component3
```

做成 Product columns。

未来 Marketplace 要：

```text
Included Components
Number of Pieces
Component UPC
```

由 Relationship Resolver 计算。

AI 不应该猜 Bundle structure。

---

# 13. Product Images

ERP 已有 Image Links。

因此统一使用：

```text
product_assets
```

支持：

```text
ERP existing images
Vendor uploaded original images
AI generated images
```

Example:

```text
source_type = ERP
asset_type = PRODUCT_NO_BG
```

或：

```text
source_type = AI_GENERATED
asset_type = LIFESTYLE
parent_asset_id = original_image
```

---

# 14. Workflow 1 — New Arrival Validation + Selection

Workflow 1 从 VBA：

```text
Upload New Arrival List
```

当前真实 New Arrival 包含类似：

```text
Item No.
Description
Unit Price
Promotional Price
Setup Size
Features

Collection Name

Collection Marketing Copy
Product Marketing Copy
Selling Features & Benefits

Style #1
Style #2
Style #3

Color #1
Color #2
Color #3
```

这些原始内容首先进入：

```text
source_files
↓
source_records.raw_payload
```

不需要全部复制到 `batch_items`。

---

# 15. Workflow 1 Validation

每一个 New Arrival Model：

```text
Model Number
↓
Check Supabase
```

检查：

```text
Product Info exists?
Catalog by Model exists?
Catalog by Master exists when required?
Required Product Attributes available?
```

例如：

```text
2496K-1CK*

Product Info          FOUND
Catalog by Model      FOUND
Catalog by Master     MISSING

→ BLOCKED
```

VBA提示：

```text
Catalog by Master Missing

Run Workflow 0
to provide/update data
```

用户补完后：

```text
Revalidate same Batch
```

不用重新开始 Batch。

---

# 16. Workflow 1 Selection Rules

目前已有 Selection Guide。

规则主要包含：

```text
Category
Item Type
Selection

Qualification:
- Size
- Package
- Other
```

Selection mode：

```text
ADD_ALL
QUALIFIED_ONLY
DO_NOT_ADD
```

Example：

```text
Dining
Dining Table

Selection:
QUALIFIED_ONLY

Size:
<= 60"

Package:
specific freight/package criteria

Other:
No Marble or Glass Top
```

也可能存在 dependency：

```text
Nightstand
→ Follow whether related Bed is selected
```

所以 Selection Rule 必须能表达：

```text
size_condition
package_condition
other_condition
dependency_rule
```

---

# 17. Workflow 1 Human Review

Selection Rule 运行后：

```text
Suggested Selection
↓
VBA Human Review
```

用户可以：

```text
Approve
Reject
Override
Change Marketplace Category
Edit decision data
```

结果保存在：

```text
batch_items
```

而不是只存在 Excel。

---

# 18. Workflow 2 — AI Generation + Mapping + Export

Workflow 2 从 Workflow 1 Approved Batch 开始。

```text
Approved Batch Items
        ↓
Product Master
+
Canonical Attributes
+
Product Relations
+
Additional Agent Context
        ↓
Marketplace
+
Marketplace Category
        ↓
Effective Marketplace Fields
        ↓
Prompt Version
        ↓
LLM Generation
        ↓
Human Review
        ↓
Marketplace Mapping
        ↓
Template Version
        ↓
VBA Export
```

---

# 19. Marketplace Common + Category-specific Fields

一个 Marketplace 不应该每个 Category 复制整套 fields。

例如：

```text
Wayfair Common
├ SKU
├ UPC
├ Brand
├ Product Name
├ Description
├ Country
└ Weight
```

Accent Chair：

```text
+ Seat Depth
+ Seat Height
+ Back Height
+ Arm Type
```

Bed：

```text
+ Bed Size
+ Headboard Height
+ Foundation Required
```

因此：

```text
Effective Fields
=
Marketplace Common
+
Category-specific Fields
```

在数据库里：

```text
marketplace_category_id = NULL
```

表示 Marketplace Common Field。

---

# 20. Marketplace Templates Current Status

目前 Marketplace category templates 尚未拿到。

这是可以接受的。

因此目前：

```text
marketplace_fields
template_versions
CANONICAL_TO_MARKETPLACE mapping
MARKETPLACE_TO_TEMPLATE mapping
```

可以先建 schema，但 records 可以为空。

等第一个真实 Marketplace Template 到手后：

```text
Template
↓
Workflow 0
↓
Parse Sheets / Headers
↓
Human Confirm
↓
template_versions
↓
marketplace_fields
↓
mapping_sets / mapping_rules
↓
prompt_versions
↓
Workflow 2 Ready
```

所以 Marketplace Template 不会阻塞 Product Layer / Workflow 1 开发。

---

# 21. Versioning Principles

现在只对真正影响 production output 的核心 configuration 做 Versioning。

必须 version：

```text
Prompt
Mapping Set
Marketplace Template
Selection Rule Set
```

暂时不需要：

```text
workflow_versions
llm_profile_versions
output_schema_versions
validation_rule_sets
canonical_schema_versions
```

以后复杂后再拆。

---

# 22. Immutable Production Version

一旦：

```text
Prompt v4
Mapping v6
Template v12
Selection Rules v3
```

已经用于 Production Batch，

不要修改原 version。

应该：

```text
v4
↓
create v5
↓
test
↓
activate
```

旧 version 保留。

---

# 23. Batch Configuration Lock

暂时不建立复杂：

```text
config_releases
```

每个 Batch 使用：

```text
config_snapshot JSONB
```

锁定实际使用的版本。

例如：

```json
{
  "selection_rules": "OST_NEW_LISTING_v4",
  "source_mapping_product_info": "PI_STANDARD_v3",
  "catalog_mapping": "ERP_CATALOG_v2",
  "common_mapping": "OST_COMMON_v6",
  "category_mapping": "OST_BAR_STOOL_v4",
  "prompts": {
    "product_name": "OST_TITLE_v4",
    "description": "OST_DESC_v5"
  },
  "template": "OST_BAR_STOOL_TEMPLATE_v12"
}
```

Batch 开始以后：

> 新 Prompt / Mapping / Template 上线也不能改变当前 Batch。

---

# 24. Final Core Supabase Tables

目前核心设计为 **21 tables**。

---

## A. Source / Product Layer — 8 Tables

### 1. `source_files`

Workflow 0 文件层。

```text
id UUID PK

source_type TEXT
source_profile TEXT

file_name TEXT
file_hash TEXT
storage_uri TEXT

structure_type TEXT
parse_method TEXT

version_no INT
supersedes_id UUID NULL

status TEXT

uploaded_by TEXT/UUID
uploaded_at TIMESTAMPTZ

metadata JSONB
```

Typical `source_type`：

```text
PRODUCT_INFO
CATALOG_MODEL
CATALOG_MASTER
NEW_ARRIVAL
MARKETPLACE_TEMPLATE
```

---

### 2. `source_records`

文件里的 Model / Master / Row records。

```text
id UUID PK
source_file_id UUID FK

record_type TEXT

model_number TEXT
master_number TEXT NULL

sheet_name TEXT
source_row INT NULL

raw_payload JSONB
normalized_payload JSONB

parse_method TEXT
prompt_version_id UUID NULL

record_version INT

review_status TEXT
approved_by TEXT/UUID
approved_at TIMESTAMPTZ

created_at TIMESTAMPTZ
```

这里保存历史 source records。

---

### 3. `product_info_master`

当前系统认可的完整 Product Master。

建议第一版 core columns：

```text
id UUID PK

model_number TEXT UNIQUE

description TEXT
long_description TEXT

internal_category_raw TEXT
internal_category_code TEXT NULL

upc_code TEXT
collection_name TEXT

homelegance_item_no TEXT
factory_item_no TEXT
factory_id TEXT
port_of_origin TEXT

product_style TEXT
product_type TEXT
```

Physical / Logistics：

```text
pieces_per_carton INT NULL

setup_size_raw TEXT
carton_dimension_raw TEXT

cbf NUMERIC
gross_weight NUMERIC
net_weight NUMERIC

pcs_raw TEXT
freight_type_raw TEXT

product_packing TEXT
packing_material TEXT
packing_standard TEXT
carton_burst_strength TEXT
```

ERP Features：

```text
feature_1 TEXT
feature_2 TEXT
...
feature_10 TEXT
```

ERP Additional Dimensions：

```text
additional_dimension_1 TEXT
...
additional_dimension_10 TEXT
```

Fabric：

```text
fabric_color TEXT
fabric_content TEXT
fabric_cleaning_code TEXT
fabric_type TEXT
```

Origin / Commercial：

```text
country_of_origin TEXT

unit_price NUMERIC
promo_price NUMERIC
promo_expire_on DATE
oversea_direct_price NUMERIC
```

Status：

```text
availability_raw TEXT
confirmed_raw TEXT
estimated_raw TEXT

product_url TEXT
```

Version / Source：

```text
data_version INT DEFAULT 1

erp_catalog_model_source_record_id UUID NULL
erp_catalog_master_source_record_id UUID NULL
product_info_source_record_id UUID NULL

additional_product_info JSONB DEFAULT '{}'
additional_info_schema_version INT DEFAULT 1

updated_by TEXT/UUID
updated_at TIMESTAMPTZ
```

这里以后可以再增加少量真正跨 Category、长期稳定的 common fields。

---

### 4. `canonical_fields`

Homelegance Canonical Dictionary。

```text
id UUID PK

field_code TEXT UNIQUE
display_name TEXT

data_type TEXT
default_unit TEXT NULL

storage_type TEXT
storage_ref TEXT

description TEXT

active BOOLEAN

created_at TIMESTAMPTZ
updated_at TIMESTAMPTZ
```

`storage_type`：

```text
MASTER_COLUMN
ATTRIBUTE
```

Example：

```text
gross_weight
storage_type = MASTER_COLUMN
storage_ref = gross_weight
```

```text
seat_depth
storage_type = ATTRIBUTE
```

---

### 5. `category_attribute_rules`

定义某种 internal product type 应该有哪些 canonical attributes。

```text
id UUID PK

internal_category_code TEXT
product_type TEXT NULL

canonical_field_id UUID FK

requirement_level TEXT

condition_config JSONB

priority INT

active BOOLEAN

notes TEXT

created_at TIMESTAMPTZ
updated_at TIMESTAMPTZ
```

`requirement_level`：

```text
REQUIRED
EXPECTED
OPTIONAL
CONDITIONAL
```

注意：

> 这是 Homelegance internal data expectation，不是 Marketplace requirement。

---

### 6. `product_attributes`

Category-specific structured facts。

```text
id UUID PK

product_id UUID FK
canonical_field_id UUID FK

value_text TEXT
value_number NUMERIC
value_boolean BOOLEAN
value_json JSONB

unit TEXT

source_record_id UUID NULL

source_method TEXT
source_field TEXT
source_raw_value TEXT

evidence TEXT
confidence NUMERIC NULL

review_status TEXT

created_at TIMESTAMPTZ
updated_at TIMESTAMPTZ
```

建议：

```text
UNIQUE(product_id, canonical_field_id)
```

当前只保存 Product 当前认可值。

历史 source 在 `source_records`。

---

### 7. `product_relations`

Master / Bundle / Component relationship。

```text
id UUID PK

parent_product_id UUID FK
child_product_id UUID FK

relation_type TEXT
quantity NUMERIC

source_record_id UUID NULL

metadata JSONB

active BOOLEAN

created_at TIMESTAMPTZ
updated_at TIMESTAMPTZ
```

Examples：

```text
COMPONENT
VARIANT_OF
SET_COMPONENT
```

---

### 8. `product_assets`

图片与其他 Product Assets。

```text
id UUID PK

product_id UUID FK

asset_type TEXT
source_type TEXT

source_url TEXT
storage_uri TEXT

sequence_no INT

parent_asset_id UUID NULL

generation_prompt_version_id UUID NULL

metadata JSONB

status TEXT
approved_by TEXT/UUID NULL

created_at TIMESTAMPTZ
updated_at TIMESTAMPTZ
```

---

# B. Marketplace / Configuration Layer — 9 Tables

## 9. `marketplaces`

```text
id UUID PK

marketplace_code TEXT UNIQUE
marketplace_name TEXT

default_market TEXT

account_manager TEXT

active BOOLEAN

created_at TIMESTAMPTZ
updated_at TIMESTAMPTZ
```

Example：

```text
WF
OST
AMZ
HD
```

---

## 10. `marketplace_categories`

不要和 `marketplaces` 合并。

一个 Marketplace 有很多 Categories。

```text
id UUID PK

marketplace_id UUID FK

external_category_code TEXT NULL
category_name TEXT

taxonomy_path TEXT
parent_category_id UUID NULL

active BOOLEAN

valid_from DATE NULL
valid_to DATE NULL

metadata JSONB
```

目前没有 Template/Taxonomy 时可以先为空。

---

## 11. `product_marketplaces`

Persistent Product ↔ Marketplace relationship。

```text
id UUID PK

product_id UUID FK
marketplace_id UUID FK
marketplace_category_id UUID NULL

enabled BOOLEAN

listing_status TEXT
approval_status TEXT

marketplace_sku TEXT
marketplace_listing_id TEXT

account_manager TEXT

first_listed_at TIMESTAMPTZ NULL
last_updated_at TIMESTAMPTZ NULL

metadata JSONB
```

---

## 12. `marketplace_fields`

Marketplace Field Dictionary。

```text
id UUID PK

marketplace_id UUID FK
marketplace_category_id UUID NULL

field_code TEXT
field_name TEXT

data_type TEXT
unit TEXT NULL

required BOOLEAN

allowed_values JSONB
validation_config JSONB

active BOOLEAN

created_at TIMESTAMPTZ
updated_at TIMESTAMPTZ
```

规则：

```text
category_id = NULL
→ Marketplace Common Field

category_id != NULL
→ Category-specific Field
```

目前可以建表但暂时为空。

---

## 13. `mapping_sets`

所有 Mapping 的 version controller。

```text
id UUID PK

mapping_code TEXT
mapping_type TEXT

source_type TEXT NULL
source_profile TEXT NULL

marketplace_id UUID NULL
marketplace_category_id UUID NULL

template_version_id UUID NULL

parent_mapping_set_id UUID NULL

version INT
status TEXT

created_by TEXT/UUID
created_at TIMESTAMPTZ
```

`mapping_type`：

```text
SOURCE_TO_CANONICAL
CANONICAL_TO_MARKETPLACE
MARKETPLACE_TO_TEMPLATE
```

Example：

```text
PI_STANDARD
SOURCE_TO_CANONICAL
v3
```

```text
OST_COMMON
CANONICAL_TO_MARKETPLACE
v6
```

```text
OST_BAR_STOOL
CANONICAL_TO_MARKETPLACE
v4
parent = OST_COMMON v6
```

---

## 14. `mapping_rules`

Mapping Set 内的具体 rules。

```text
id UUID PK
mapping_set_id UUID FK

sequence_no INT
priority INT

source_type TEXT
source_ref TEXT
source_config JSONB

fallback_config JSONB

target_type TEXT
target_ref TEXT

transform_code TEXT
transform_config JSONB

static_value TEXT

prompt_version_id UUID NULL

required BOOLEAN
on_missing TEXT

apply_condition JSONB

notes TEXT
active BOOLEAN
```

`source_type`：

```text
SOURCE_FIELD
CANONICAL
GENERATED
COMPUTED
STATIC
RELATIONSHIP
```

`target_type`：

```text
CANONICAL
MARKETPLACE_FIELD
TEMPLATE_FIELD
```

---

### Example — Source to Canonical

```text
Source:
"Seat Depth"

Target:
canonical.seat_depth

Transform:
PARSE_INCH
```

---

### Example — Canonical to Marketplace

```text
canonical.seat_depth

↓

Wayfair Seat Depth
```

---

### Example — Computed

```text
sources:
width
depth
height

transform:
DIMENSION_STRING

↓

80"W x 35"D x 32"H
```

---

### Example — Static

```text
Condition
← New
```

---

### Example — Relationship

```text
Included Components
← product_relations
```

---

## 15. `template_versions`

Marketplace Excel Template Version Registry。

```text
id UUID PK

template_code TEXT

marketplace_id UUID
marketplace_category_id UUID

version INT

file_name TEXT
storage_uri TEXT
file_hash TEXT

sheet_name TEXT
header_row INT
data_start_row INT

template_structure JSONB

status TEXT

uploaded_by TEXT/UUID
uploaded_at TIMESTAMPTZ
```

`template_structure` 可以保存 Workflow 0 自动读取出的：

```text
Sheets
Headers
Columns
Other structural metadata
```

现在 template 还没有：

> 这张表可以是空表。

---

## 16. `prompt_versions`

Workflow 0 / Workflow 2 共用 Prompt Registry。

```text
id UUID PK

prompt_code TEXT
task_code TEXT

marketplace_id UUID NULL
marketplace_category_id UUID NULL

version INT

system_prompt TEXT
user_template TEXT

input_schema JSONB
output_schema JSONB

model_config JSONB
qa_config JSONB

status TEXT

created_by TEXT/UUID
created_at TIMESTAMPTZ
```

Examples：

```text
PRODUCT_INFO_NORMALIZER v3
ATTRIBUTE_EXTRACTOR v2

OST_PRODUCT_NAME v4
OST_DESCRIPTION v5

WF_PRODUCT_NAME v1
```

Production-used version immutable。

---

## 17. `selection_rules`

Workflow 1 Selection Guide。

```text
id UUID PK

marketplace_id UUID

rule_set_code TEXT
rule_set_version INT

priority INT

category TEXT
item_type TEXT

selection_mode TEXT

size_condition JSONB
package_condition JSONB
other_condition JSONB

dependency_rule JSONB

target_marketplace_category_id UUID NULL

status TEXT

notes TEXT
created_at TIMESTAMPTZ
```

`selection_mode`：

```text
ADD_ALL
QUALIFIED_ONLY
DO_NOT_ADD
```

Rows with same：

```text
rule_set_code + rule_set_version
```

组成一个完整 Selection Rule Set。

不需要额外 `selection_rule_sets` table。

---

# C. Batch / Workflow Layer — 4 Tables

## 18. `batches`

每一次 Workflow 1→2 execution。

```text
id UUID PK

batch_code TEXT UNIQUE

marketplace_id UUID

new_arrival_source_file_id UUID

status TEXT
current_stage TEXT

output_folder TEXT

config_snapshot JSONB

item_count INT
selected_count INT
error_count INT

summary JSONB

created_by TEXT/UUID

started_at TIMESTAMPTZ
completed_at TIMESTAMPTZ NULL
```

Example stages：

```text
WF1_VALIDATE
WF1_SELECTION
WF1_REVIEW

WF2_GENERATE
WF2_REVIEW
WF2_EXPORT

COMPLETED
BLOCKED
```

---

## 19. `batch_items`

每个 New Arrival model 的 Batch Work State。

```text
id UUID PK

batch_id UUID FK
source_record_id UUID FK

model_number TEXT
product_id UUID NULL

product_master_version INT NULL

master_number TEXT NULL
item_role TEXT

internal_category TEXT
item_type TEXT

product_info_status TEXT
catalog_model_status TEXT
catalog_master_status TEXT
attribute_status TEXT

selection_rule_id UUID NULL
selection_result TEXT

marketplace_category_id UUID NULL

user_decision TEXT
user_edits JSONB

workflow1_status TEXT
workflow2_status TEXT

created_at TIMESTAMPTZ
updated_at TIMESTAMPTZ
```

New Arrival 原始 columns 不需要全部复制进来。

仍然保存在：

```text
source_records.raw_payload
```

---

## 20. `batch_field_values`

Workflow 2 resolved fields + AI + Human Review。

```text
id UUID PK

batch_item_id UUID FK
marketplace_field_id UUID FK

value_type TEXT

source_ref TEXT
source_facts JSONB

prompt_version_id UUID NULL
mapping_rule_id UUID NULL

system_value JSONB

override_value JSONB
final_value JSONB

export_text TEXT NULL

qa_status TEXT
qa_details JSONB

user_decision TEXT

reviewed_by TEXT/UUID
reviewed_at TIMESTAMPTZ

created_at TIMESTAMPTZ
updated_at TIMESTAMPTZ
```

`value_type`：

```text
CANONICAL
GENERATED
COMPUTED
STATIC
RELATIONSHIP
```

Example：

```text
Seat Depth
value_type = CANONICAL
system_value = 21.5
final_value = 21.5
```

Product Name：

```text
value_type = GENERATED

system_value =
"Arden Tufted Swivel Accent Chair"

user_decision =
APPROVE
```

Human Edit：

```text
override_value =
"..."

final_value =
"..."
```

---

## 21. `batch_issues`

统一处理 Workflow 0/1/2 Exceptions。

```text
id UUID PK

batch_id UUID FK
batch_item_id UUID NULL

stage TEXT
field_code TEXT NULL

issue_type TEXT
severity TEXT

message TEXT

current_value JSONB
suggested_value JSONB

source_ref TEXT
rule_ref TEXT

resolution_status TEXT
resolution_notes TEXT

created_at TIMESTAMPTZ
resolved_at TIMESTAMPTZ NULL
```

Examples：

```text
PRODUCT_INFO_MISSING
CATALOG_MODEL_MISSING
CATALOG_MASTER_MISSING

CANONICAL_ATTRIBUTE_MISSING

AI_GENERATION_FAILED

FIELD_REQUIRED
FIELD_TOO_LONG
INVALID_ALLOWED_VALUE

TEMPLATE_MAPPING_MISSING
```

---

# 25. Important Relationships

整体 ERD mental model：

```text
source_files
     │
     └──< source_records
               │
               ▼
       product_info_master
          │      │      │
          │      │      └──< product_assets
          │      │
          │      └──< product_relations
          │
          └──< product_attributes
                    │
             canonical_fields
                    ▲
                    │
         category_attribute_rules


marketplaces
     │
     ├──< marketplace_categories
     │          │
     │          └──< marketplace_fields
     │
     └──< product_marketplaces


mapping_sets
     │
     └──< mapping_rules

template_versions
prompt_versions
selection_rules


source_records(New Arrival)
        │
        ▼
      batches
        │
        └──< batch_items
                  │
                  └──< batch_field_values
                  │
                  └──< batch_issues
```

---

# 26. Common + Category Mapping Inheritance

不要：

```text
OST Bar Stool
→ copy 100 common mappings

OST Bed
→ copy same 100 mappings
```

而是：

```text
OST_COMMON v6
│
├── OST_BAR_STOOL v4
├── OST_BED v5
└── OST_ACCENT_CHAIR v3
```

Category Mapping：

```text
parent_mapping_set_id
= OST_COMMON v6
```

Runtime：

```text
Effective Mapping
=
Parent Common Mapping
+
Category Mapping
+
Category Override
```

Category-specific rule 如果 target 相同：

> Child overrides parent.

---

# 27. Product Info → Marketplace Example

假设 Product：

```text
Model:
1003DGY-1
```

Product Master：

```text
description = Swivel Chair
collection = Lavon
gross_weight = 46
fabric_color = Dark Gray
fabric_type = Velvet
```

ERP Additional Dimension：

```text
Seat Width: 21"
Seat Depth: 21.5"
Seat Height: 18.5"
```

Feature：

```text
360-degree swivel
Assembly required
Weight capacity: 300lbs
```

---

## Workflow 0

Parser：

```text
Seat Width: 21"
↓
canonical.seat_width = 21 in

Seat Depth: 21.5"
↓
canonical.seat_depth = 21.5 in

360-degree swivel
↓
canonical.swivel = true

Weight capacity: 300lbs
↓
canonical.weight_capacity = 300 lb
```

存进：

```text
product_attributes
```

---

## Workflow 2

假设未来 Wayfair Accent Chair 要：

```text
Seat Width
Seat Depth
Swivel
Weight Capacity
Product Name
Description
```

Mapping：

```text
Wayfair Seat Width
← canonical.seat_width

Wayfair Seat Depth
← canonical.seat_depth

Wayfair Swivel
← canonical.swivel

Wayfair Weight Capacity
← canonical.weight_capacity
```

Content：

```text
Product Name
← AI Generate

Description
← AI Generate
```

AI Input：

```text
Product Master
+
Product Attributes
+
Additional Product Info
+
Marketplace Rules
+
Prompt Version
```

---

# 28. AI Grounding Rule

最重要的 AI rule：

```text
Known Structured Fact
→ Direct

Semi-structured but deterministic
→ Parser

Relationship data
→ Relationship Resolver

Fact exists in text
→ AI Extract

Fact does not exist
→ MISSING / HUMAN / SUPPLIER

Marketing Content
→ AI Generate
```

绝不允许：

```text
Missing factual field
↓
LLM guess
```

---

# 29. Marketplace Template Is Not Available Yet

目前这是正常状态。

所以 Phase 1：

```text
marketplace_categories
marketplace_fields
template_versions
CANONICAL_TO_MARKETPLACE mappings
MARKETPLACE_TO_TEMPLATE mappings
```

可以：

> 建 schema，但部分保持 empty。

这不会阻塞：

```text
Workflow 0 Product Info
Workflow 0 Catalog
Workflow 1 New Arrival
Workflow 1 Selection
```

---

# 30. Current Implementation Priority

## Phase A — Product Workflow 0

先做：

```text
source_files
source_records
product_info_master
canonical_fields
category_attribute_rules
product_attributes
product_relations
product_assets
prompt_versions
mapping_sets
mapping_rules
```

目标：

```text
Product Info Folder
↓
Recognize
↓
Parse / LLM
↓
Human Confirm
↓
Supabase Product Master
```

---

## Phase B — Catalog Workflow 0

```text
Catalog by Model
↓
Product Master / Attributes

Catalog by Master
↓
Product Relations
```

---

## Phase C — Workflow 1

```text
New Arrival
↓
Batch
↓
Coverage Validation
↓
Selection Rules
↓
Human Review
↓
batch_items
```

---

## Phase D — Marketplace Templates 到手以后

```text
Template Workflow 0
↓
Marketplace Categories
↓
Marketplace Fields
↓
Template Version
↓
Marketplace Mapping
↓
Prompt
↓
Workflow 2
```

---

# 31. Tables Not Needed Yet

为了防止 Supabase 过度复杂，暂时不要建：

```text
workflow_versions
workflow_steps

llm_profile_versions

output_schema_versions

validation_rule_sets
validation_rules

canonical_schema_versions

config_releases
config_release_components

selection_rule_sets

separate AI output tables

separate listing value tables
```

目前：

```text
prompt_versions.model_config
prompt_versions.output_schema

mapping_rules.transform_config

batches.config_snapshot

batch_field_values
```

已经足够。

---

# 32. Security Principle

如果 VBA 后面直接调用 Supabase：

> 不要把高权限 `service_role` key 写进分发给员工的 `.xlsm`。

VBA 可以作为客户端，但应该使用：

```text
restricted authentication
RLS
limited API permission
```

如果未来某些操作必须 elevated privilege，再使用：

```text
Supabase Edge Function
```

作为很窄的 privileged endpoint。

不需要因此部署完整 backend。

---

# 33. Final Mental Model

```text
SOURCE
ERP / Product Info / New Arrival / Templates
        ↓
source_files + source_records
        ↓

NORMALIZATION
Direct
Parser
Relationship
Controlled AI Extract
        ↓

PRODUCT
product_info_master
product_attributes
product_relations
product_assets
        ↓

CANONICAL
canonical_fields
category_attribute_rules
        ↓

MARKETPLACE
marketplaces
marketplace_categories
marketplace_fields
product_marketplaces
        ↓

CONFIGURATION
mapping_sets
mapping_rules
prompt_versions
template_versions
selection_rules
        ↓

BATCH
batches
batch_items
batch_field_values
batch_issues
        ↓

VBA
Human Review
Excel Export
        ↓

MARKETPLACE
```

最核心的设计原则可以浓缩成四句话：

> **Product Facts normalize once.**
> **Marketplace representations remain separate.**
> **Configuration changes are versioned, not hardcoded into VBA.**
> **VBA remains the human-facing Excel application; Supabase becomes the shared multi-marketplace backend.**

这版就是我现在建议作为你 Supabase 项目的 **正式 v1 architecture context**。后面 Marketplace templates 到手，主要是在这套架构里面补 `marketplace_fields → mapping → template → prompt` 的 records，不应该再推翻 Product / Batch 基础架构。
