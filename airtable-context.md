可以，你现在这个方向会比我上一版更简洁，而且更贴合你真正的使用方式。你不是要把 Airtable 做成 workflow engine，而是做成一个 **“Prompt 控制台 + Marketplace 批量生成工作台”**。

我建议你直接收敛成 **2 条主业务链**。

## 1. Prompt 管理链

Airtable 只显示每个 Prompt 的 **当前版本**，历史版本全部留在 Supabase。

结构可以是：

```text
Airtable Prompt Manager
        │
        ├── Current Prompt
        ├── Current Version
        ├── API Status
        ├── Update
        └── Rollback
                │
                ▼
        Supabase prompt_versions
        ├── v1
        ├── v2
        ├── v3 ← current
        └── v4 draft...
```

### Airtable 页面上建议显示什么

每一个 Prompt record 可以对应：

```text
Marketplace: Wayfair

Applicable Categories:
[All] / [Living Room Chairs] / [Dining Tables] ...

Current Version:
v5

API Status:
🟢 Active

Last Updated:
2026-08-27

Updated By:
xxx
```

然后操作：

```text
[Edit / Update]
[Test]
[Activate]
[Rollback]
```

这里你的想法是对的：

> Airtable 不需要展示所有旧版本。

旧版本应该完全是 Supabase 的 version history。

---

# Prompt 应该包含什么？

我建议不要只有一个大 `prompt` field。

至少拆成下面这些模块。

| 模块                         | 用途                                      |
| -------------------------- | --------------------------------------- |
| `instruction`              | 核心生成规则                                  |
| `output_schema`            | API 必须返回什么 JSON                         |
| `few_shots`                | 正确示例                                    |
| `optimization_preferences` | SEO / AEO / conversion 等策略              |
| `project_context`          | marketplace / company / product context |
| `applicable_categories`    | 哪些 category 使用                          |
| `model_settings`           | model / temperature 等                   |
| `version`                  | Prompt version                          |
| `status`                   | Active / Draft                          |

我比较建议 Prompt 本身是 **模块化的**：

```text
SYSTEM / ROLE
↓
MARKETPLACE RULES
↓
PROJECT CONTEXT
↓
OPTIMIZATION PREFERENCES
↓
PRODUCT CONTEXT
↓
FEW-SHOT EXAMPLES
↓
OUTPUT SCHEMA
```

而不是一个 10,000 字的 prompt 全塞在一起。

---

## `optimization_preferences`

你提到的 AEO 就很适合放这里。

例如：

```text
SEO:
- natural keyword coverage
- category terminology
- avoid keyword stuffing

AEO:
- answer likely customer intent
- use concrete differentiators
- make product facts easy to extract
- prioritize specific useful information

Conversion:
- benefit-led wording
- readable
- avoid generic filler
```

以后甚至可以是：

```text
SEO weight: Medium
AEO weight: High
Conversion weight: High
```

不过第一版不用做得太复杂，文字规则就够。

---

# `project_context selection`

这个我建议你一定要有。

但不是让用户每次手动选很多 context。

可以设计成：

```text
Context Profile:
Wayfair Standard
Wayfair Upholstery
Amazon Standard
Home Depot Standard
```

然后 Supabase 根据 profile 自动拼：

```text
Company Context
+
Marketplace Rules
+
Listing Strategy
+
Category Rules
```

这样以后 context 变更不用改 prompt。

---

# Category：`All` + multi-select

这个设计合理。

例如：

```text
Applicable Categories:

☑ All
```

或者：

```text
☑ Living Room Chairs
☑ Sofas
☑ Accent Chairs
```

Routing rule：

```text
如果存在具体 category match
→ 使用具体 Prompt

否则
→ fallback 到 All
```

这里最好定一个优先级：

```text
Specific Category
>
All
```

例如：

```text
Wayfair + Dining Table
```

有 Dining Table 专用规则就用它。

没有：

```text
Wayfair + All
```

自动 fallback。

这样不用为每一个 taxonomy 建 Prompt。

---

# 你不要 Content Type，我赞成

以前：

```text
Product Name Prompt
Romance Prompt
Bullet Prompt
```

现在变成：

```text
Wayfair Listing Generation Prompt
```

一次让 LLM 返回：

```json
{
  "product_name": "...",
  "product_description": "...",
  "feature_bullets": [
    "...",
    "...",
    "..."
  ]
}
```

这反而更合理。

因为 LLM 可以同时理解：

```text
Product Facts
↓
完整 listing positioning
↓
Title + Romance + Bullets
```

而不是三个 API request 各写各的，容易重复甚至互相矛盾。

---

# HTML vs Plain Text

也不需要做两套 workflow。

直接让 `output_schema` 定义。

例如 Wayfair：

```json
{
  "product_name": "string",
  "product_description": "string",
  "feature_bullets": [
    "string"
  ]
}
```

某 marketplace：

```json
{
  "product_name": "string",
  "description_html": "string",
  "bullet_1": "string",
  "bullet_2": "string",
  "bullet_3": "string"
}
```

也就是说：

> Workflow 不关心内容格式。

它只负责：

```text
Prompt Version
+
Output Schema
→ LLM
```

然后 parser 根据 schema 拆字段。

---

# 2. Content Generation Chain

你现在的设计我建议直接变成：

```text
Marketplace Page
        ↓
Paste Model Numbers
        ↓
[Generate]
        ↓
Supabase
Resolve Product Context
        ↓
Resolve Active Prompt
        ↓
LLM Batch Generation
        ↓
JSON Output
        ↓
Parse
        ↓
Airtable Editable Grid
```

每个 Marketplace 独立 Interface/Page：

```text
Wayfair Generator
Amazon Generator
Home Depot Generator
Overstock Generator
```

这样用户根本不用再：

```text
Select Marketplace
Select Content Type
Select Product
```

这些全部已经由页面决定。

---

# 用户实际操作可以非常简单

例如进入：

## Wayfair Listing Generator

Input：

```text
Paste Model Numbers

B2053-13
B2053-14
B2053-15
B2053-16
```

点击：

```text
[Generate Listings]
```

后台：

```text
4 Model Numbers
      ↓
Supabase Query
      ↓
Product Info Master
Product Attributes
Long Description
Features
Dimensions
Materials
Existing Content
...
      ↓
Resolve Wayfair Prompt
      ↓
LLM
```

然后 Airtable 自动生成：

| Model    | Product Name | Product Description | Feature Bullets |
| -------- | ------------ | ------------ | --------------- |
| B2053-13 | ...          | ...          | ...             |
| B2053-14 | ...          | ...          | ...             |
| B2053-15 | ...          | ...          | ...             |

用户直接在 cell 里面修改。

---

# Human Review 也可以大幅简化

你的想法对。

不用：

```text
Generated
→ Review
→ Edit
→ Approve
→ Final
```

这么多步骤。

可以直接：

```text
Generated
↓
Editable Cells
↓
User 修改
↓
[Confirm / Save]
```

例如：

| Model | AI Product Name | Final Product Name |
| ----- | --------------- | ------------------ |

我甚至觉得你不需要给用户显示两列。

UI 上直接：

```text
Product Name
Romance
Bullets
```

生成后直接 editable。

但后台 Supabase **仍然应该保留**：

```text
raw_ai_output
final_output
```

用户看不到也没关系。

这样以后你还能知道：

> AI 原本写了什么，以及人工改了什么。

---

# 一个重要设计：不要让 LLM 一次返回 50 个 Product 的巨大 JSON

虽然前端是 batch：

```text
20 Model Numbers
→ Generate
```

但后端最好不要真的：

```text
20 products → 一个巨大 prompt → 一个巨大 response
```

更稳定的做法是：

```text
Batch Request
      ↓
20 generation jobs
      ↓
每个 Product 独立调用
      ↓
汇总结果
```

或者小 batch：

```text
5 products / API request
```

原因很简单：

* 一个 SKU 出错不会拖死全部
* JSON 更容易 parse
* retry 更方便
* token usage 可控
* product context 不容易混淆
* LLM 不容易把 A SKU feature 写去 B SKU

**用户感知是一次 batch，后台不需要真的是一次 LLM call。**

这个区别非常重要。

---

# Situation 其实就变得很少了

你现在的 Airtable 业务场景可以收敛到大概 6 个。

### Situation 1：正常批量生成

```text
Paste Models
→ Generate
→ Edit
→ Save
```

这是 80% 使用情况。

### Situation 2：某 Model 找不到

例如：

```text
B2053-99
```

Supabase 没有：

```text
Status: Product Not Found
```

不要调用 LLM。

### Situation 3：Product Context 不完整

例如缺：

```text
Material
Dimensions
Features
```

可以：

```text
Warning: Missing Product Information
```

根据 required fields 决定：

```text
Generate Anyway
or
Blocked
```

### Situation 4：Category-specific Prompt

例如：

```text
SKU → Dining Table
```

系统：

```text
Wayfair + Dining Table
```

如果存在：

```text
Dining Table Prompt
```

就用。

否则：

```text
Wayfair + All
```

### Situation 5：LLM / JSON Error

例如：

```text
JSON parse failed
```

后台自动：

```text
Retry
```

还是失败：

```text
Generation Failed
```

用户只看到这一行 Retry。

### Situation 6：Prompt 更新 / Rollback

Prompt v5 效果不好：

```text
Rollback
↓
Select v4
↓
v4 Active
↓
新的 generation 全部使用 v4
```

已经生成的内容不受影响。

---

# 我现在会把 Airtable 收敛成两个核心区域

## A. Prompt Manager

大概：

```text
Marketplace
Prompt Name
Applicable Categories
Current Version
Instruction
Few Shot
Optimization Preference
Context Profile
Output Schema
Model
API Status
Last Updated

[Test]
[Update]
[Rollback]
```

---

## B. Marketplace Generators

例如：

```text
Wayfair
Amazon
Home Depot
Overstock
```

每页：

```text
Paste Model Numbers

[Generate]
```

下面就是：

```text
Model
Product Name
Romance
Bullet
Status
```

直接 editing。

---

# 后端对应关系

最后 architecture 就非常清楚：

```text
                    AIRTABLE
     ┌─────────────────────────────────┐
     │                                 │
Prompt Manager                  Marketplace Generator
     │                                 │
     │ Update / Rollback               │ Batch Generate
     ▼                                 ▼
                SUPABASE EDGE FUNCTIONS
                         │
           ┌─────────────┼──────────────┐
           ▼             ▼              ▼
     prompt_versions   Product DB    Workflow Runs
           │             │
           └──────┬──────┘
                  ▼
             Context Builder
                  ↓
                LLM
                  ↓
          Structured JSON
                  ↓
              Parser
                  ↓
                Airtable
```

这版我认为比之前 **Prompt + Generation Queue + Review Queue + Issue Queue + Batch table** 那种方案更适合你。

你的实际业务并没有复杂到需要做一个 Jira 式 workflow system。Airtable 应该保持很轻：

> **Prompt Manager + Marketplace Generation Workspace。**

而真正复杂的 version、routing、context retrieval、batch jobs、retry、history，全部藏在 Supabase 后面。
