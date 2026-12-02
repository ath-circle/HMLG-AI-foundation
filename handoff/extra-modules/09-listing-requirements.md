# 09 · Listing Requirements（Listing 需求单）

> **一句话**：给 **account manager** 用的结构化表单：每个平台、每组类目填一张"需求单"，一段一段（Title / Description / Bullets…）写清楚 listing 必须长什么样（格式、例子、可用字段、禁用词、长度、单位偏好、最终格式）。**做 prompt 的人照着这张表做**。它**不会自动**驱动生成——是人和人之间的"规格书"，结构化后可导出 CSV。

## 1. 位置

| 项 | 值 |
|---|---|
| 页面 | `/listing-requirements/`（`web/listing-requirements/`：`index.html` 极薄，`app.js`（~770 行）、`model.js`（纯函数，Node 可测）、`style.css`、`tour.js`、`guide.html`）；首页"Content quality & prompts → Listing Requirements" |
| 权限 | **任何启用的账号**都能看/改/Fork/归档任何一张（用户的选择，页面说明里写明；两人同改后保存者覆盖前者） |
| 数据 | 表 `listing_requirements`（2 行：1 个 Active，1 个 Archived）；RPC `listing_req_options()`（页面需要的下拉：平台、类目、fact/attribute 名）、`listing_req_example(model)`（某个产品的 fact+attribute 真实值，用于预览）、`listing_req_purge_archived(days)`（清理超 30 天的归档） |
| 访问方式 | **页面直连 supabase-js**（`sb.from('listing_requirements')` + RLS 策略 insert/read/update 给 authenticated，无 delete），不经 Edge Function |
| 迁移 | `sql/124_listing_requirements.sql` |
| 测试 | `node scripts/test_listing_requirements.mjs`（只测 `model.js`） |

![Listing Requirements](../images/08-listing-requirements.jpg)

## 2. 数据模型（`model.js` 头部注释就是规格）

```
sheet   = { title, marketplace, taxonomies[], brand_voice, unit_pref{}, final_format{}, sections[], status('draft'|'submitted') }
section = { id, name, format[], examples[], info[], avoid[], length{ unit('characters'|'words'), min, max }, bullets_amount?, note? }
format  = token 列表: { t:'attr', v:'seat_width' } | { t:'text', v:'Seat height: ' } | { t:'ai', v:'one sentence on comfort' }
info / avoid = [{ kind:'fact'|'attr'|'custom', name }]
```
- 平台只能选 6 个营业平台（`Wholesale, Wayfair, Amazon, Home Depot, Overstock, Walmart`；故意固定，避免挑到 `marketplaces` 表里的测试平台）。
- **Fact 与 Attribute 在页面上合成一个字段列表**（共约 65 个名字，按 身份与分类/文案与描述/尺寸/重量包装产地/材质颜色/功能/平台筛选属性/其他 分组），导出 CSV 时仍分两列。`set_pieces` 在 identity 组（已替换 `bundle_components`）。
- 单位偏好：英寸写法（`"`/in/inch/inches）、重量（lb/lbs/pounds）、尺寸分隔符（x/×/by）、数字（小数/分数）；最终格式：纯文本/HTML/Markdown/其他。
- 状态：草稿可随时保存；**提交**时检查必填项并列出缺什么（点击跳到对应 step）。
- 归档：从列表拿走、**30 天后自动删除**（页面显示还剩几天），归档期间可恢复，归档的表只读。
- Fork：复制成 "…(copy)" 新草稿，保存后才真正存在。

## 3. 使用流程

1. 首页打开 **Listing Requirements**（登录）。**+ New sheet**。
2. **三个 step**（可来回切，不丢内容）：① 基本信息（标题、Marketplace、Taxonomy（大类 `Seating` 和具体类型 `Seating | Sofas` 分开选）、Brand voice、单位偏好）；② Format 规则（每个 section：Format 的 token、至少 1 个完整 Example、Info for AI、Avoid、长度、Bullets amount、Note）；③ Final format（格式必填、说明、例子）。
3. 字段栏：点 Info/Avoid 框，右侧展开字段列表（每个字段下面显示示例产品上的真实值）；可拖入或点击加入；上方分类按钮和搜索框缩小范围；输入型号"载入"可换示例产品。
4. 左侧**预览**用示例产品真实值填 format：绿=真实值，黄色虚线=该产品没有这个值，斜体=AI 写的部分，字数超范围变红（窗口窄时隐藏）。
5. **保存草稿** → 填完 **提交**。**Fork / 归档 / 导出 CSV**（单张、勾选多张、导出当前列表）。CSV：每个 section 一行，整表层面的答案在每行重复。

## 4. 特别点

- 页面是纯前端 + RLS 的"小型 CRUD"，与生成管线**没有自动连接**。这是故意的：规格书先由人确认，再由做 prompt 的人落到 Field Prompt Manager（05）。
- 现在只有 1 张活跃的单子（Overstock – ALL，已提交）；用户尚未大量使用。
- 用户曾多次强调"不要让人在平台列表里挑到测试平台"，所以列表固定。

## 5. 通用适配点

| 可复用件 | 说明 |
|---|---|
| **sheet → sections → format tokens（attr/text/ai）** 的结构 | 任何"规格书/模板表单"都能套；format 用 token 列表而不是自由文本，所以预览、校验、CSV 导出都是纯函数 |
| `model.js` 纯函数 + Node 测试 | 业务规则不依赖 DOM/网络，可单测 |
| 字段栏按组分类 + 示例值内联展示 | 让非技术人员写"用哪些字段"时不用猜字段长什么样 |
| 归档 30 天后自动清理 | 比物理删除更安全的删除语义 |

## 6. 已知问题 / 建议

- 直连表，所以受 §01-4.1 的权限现状影响（authenticated 可改任何人的单子，没有"只能改自己的"约束，这是用户接受的）。
- 它的字段名列表来自 `listing_req_options()`，新增 fact（如 `set_pieces`）要在 `prompt_ref_fact_fields` 里加，页面才会列出。
