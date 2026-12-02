# 03 · 分类体系（类目 / 品类 / 平台类目）

> **一句话**：每个产品都有 `internal_category`（大类，如 Bedroom）和 `internal_item_type`（品类，如 Beds）。它们由 ERP 的 `Categories` 文本经**规则表**翻译而来；这两个值决定用哪套字段规则、哪套类目偏好/合规说明，也是导出到平台类目的依据。

## 1. 位置

| 项 | 值 |
|---|---|
| 没有独立页面 | 规则在表里改（SQL 或 Supabase 表格）；类目偏好在 Field Prompt Manager 的 "Category preferences" 页；平台类目路由（`marketplace_category_routes`）只在 SQL/Supabase 表格里改（原来的页面功能已搁置） |
| 数据表 | `erp_category_map`（翻译规则 28 行）、`pim_taxonomy`（有效的类目/品类 92 行）、`taxonomy_preferences`（99）、`compliance_rules`（4）、`marketplace_categories`（80）、`marketplace_category_routes`（89） |
| 函数 | `erp_taxonomy_resolve(ids)`、`erp_taxonomy_diff()`、`pim_taxonomy_sync()`、`taxonomy_preference_json(cat, item_type)`、`field_rules_resolve(mp, cat, item_type)` |
| 迁移 | `sql/164`（没有品类 → Other）、`165`（Sectional Set Packs → Sectionals）、`166`/`167`（规则表 + 切换）、`168`（套装补空，已停用） |

## 2. 四张"分类"表的分法（用户 2026-11-23 拍板）

| 类别 | 表 | 性质 |
|---|---|---|
| **内容表**（有哪些类目） | `pim_taxonomy`、`marketplace_categories` | 清单；`pim_taxonomy` 由 `pim_taxonomy_sync()` 根据产品自动补，不手工维护 |
| **映射规则表**（怎么对应） | `erp_category_map`、`marketplace_category_routes` | 规则；"导入 ERP 类目 → PIM 类目 → 各平台类目"三段式 |

三段式：`ERP Categories 文本 → (erp_category_map) → PIM 类目/品类 → (marketplace_category_routes) → 平台类目（marketplace_categories）`。

## 3. ERP 类目 → PIM 类目（`erp_taxonomy_resolve`）

规则表 `erp_category_map` 的列：`phase`(1/2)、`priority`、`match_erp_category`、`match_category_in[]`、`match_item_type_regex`、`requires_components`、`description_regex`、`description_not_regex`、`result_category`、`result_item_type`（可用 `\1` 引用正则捕获）、`note`。完整 28 行见 `appendix/erp_category_map.md`。

**解析顺序（单个产品）**
1. **Phase 1**：用 ERP `Categories` 文本（形如 `Bedroom;Queen Beds`，`;` 左为类目、右为品类）。有"精确文本"的行直接命中（13 行：同一商品的尺寸变体合并，如 `Bedroom;King Beds/Queen Beds/Full Beds…` → Bedroom / Beds；`Mattress;Queen Mattresses…` → Mattress / Mattresses；Seating 下若干 ERP 文本归并；`Youth;Twin Beds` → Youth / Beds）。没有精确行就按 `;` 拆分；文本里带 `|`（多值）的不拆。
2. **Phase 2**（按 `priority` 取第一条匹配）：用产品自己的事实精修——
   - 有组件（`requires_components=true`）且描述不以 "(N)" 开头 → `<类目> Set`（Bedroom Set / Dining Sets / Living Room Set / Youth Bedroom Set / Office Set / Mattress Set）；
   - 有组件且描述里写了 "set" 或 "N pc"（即使前面有 "(2)" 箱数）→ 同样是套装；
   - 描述含 "sectional" 的有组件 Seating → **Sectionals**（不是套装）；
   - 没有组件、ERP 品类以 "Set(s)" 结尾（且不是已知套装名）、描述里写了 set / pack / N pc → **`<X> Set Packs`**（一个 SKU 卖的整套，如 Dining Set Packs 40 个、Occasional Set Packs 11 个，共 52 个；规则 priority 313）；
   - 兜底 414："any other item type stays as the ERP says"。
3. **没有任何规则命中** → 品类 `Other`（有类目的产品）；没有类目的保持 `null`（2026-11-24 实测 10 个产品没有 ERP 类目）。

**为什么不能只靠结构判断套装**：1981 个有组件的主型号里，886 个（2026-11-24 实测）描述以 "(N)" 开头（一个商品多箱，不是真套装），所以 phase-2 保留了描述条件。这是用户和我对 ERP 数据逐类核对后得出的规则。

**验证**：切换到规则表前，对当时的 5662 个产品逐一对照旧逻辑结果，差异为 0；以后改规则前先 `select * from erp_taxonomy_diff()` 看会改变多少产品。

## 4. 当前分布（2026-11-24；完整表见 `appendix/products_by_category_item_type.md`）

| 类目 | 产品数 | 主要品类 |
|---|---|---|
| Bedroom | 2809 | Beds 1055、Other 530、Bedroom Set 524、Dresser Mirrors 194、Night Stands 165、Dressers 156、Chests 153 |
| Dining | 1238 | Dining Sets 405、Dining Room Tables 230、Dining Room Chairs 182、Other 80 … |
| Seating | 792 | Sectionals 234、Accent Chairs 221、Chairs 99、Sofas 73、Love Seats 64、Recliners 47、Living Room Set 38 |
| Youth | 605 | Beds 180、Other 122、Youth Bedroom Set 117、Bunk & Loft Beds 80 … |
| Occasional / Office / Accent / Media / Mattress / Outdoor | 117 / 67 / 35 / 13 / 8 / 3 | … |
| （无类目） | 10 | 在 ERP 里没有 Categories |

> 注意：`Other` 品类共有几百个产品——这是"没有对应规则的 ERP 品类"的兜底，不是错误。要给它们专门的 prompt，就在 `erp_category_map` 加规则并在 Field Prompt Manager 为该品类建范围。

## 5. 类目偏好与合规（给 AI 的"类目写作说明"）

- `taxonomy_preferences`（99 行，来自用户的 `prompt_hints_final.xlsx`，2026-11-19 导入）：每个 `(category, item_type)` 一行——优先卖点（P1/P2/P3）、买家搜索关键词、`guidance`（类目写作重点文字）、`inherit`（是否叠加上一层）。品类为 `ALL` 表示该类目的默认。`taxonomy_preference_json()` 把"当前品类 + 上层"合并成一个 JSON，**附在 Call 1 的规划输入末尾**（`## CATEGORY PREFERENCES`；只在产品资料里真的有对应事实时才使用）。
- `compliance_rules`（4 行）：STURDY/ASTM F2057（柜类儿童家具）、Bunk beds（CPSC）、CertiPUR-US、Display Cubes。会**自动并入类目偏好 JSON**，页面上不能改（只能 SQL）。适用范围 `applies_to` 是我基于表格推断的（原表无范围列）。
- `v_taxonomy_preferences_unmatched`：表格里有、线上没有的类目/品类（31 行，如床/床垫尺寸品类线上不存在）；现在没有对应品类的产品都归 `Other`（747 个）。
- 用户决定：ALL 层的 "Points in category"（P1）/"No Assembly"（P2）当普通特点用。

## 6. 平台类目层（待讨论的一块）

- `marketplace_categories`（80）：各平台自己的类目（外部码、名称、路径）；OVSTK 30、HD 16、WMDV 16、AMZLEX 9、WFAIR 7、HD 的两个子平台各 1。
- `marketplace_category_routes`（89）：内部（类目[,品类]）→ 平台类目。两列都填 = 品类级；只填类目 = 整个大类；两列都空 = 兜底。
- **已知重复**：`marketplace_categories` 自己还有 `internal_category`/`internal_item_type` 两列（旧设计），与 routes 重复；用户说"平台类目层之后再讨论"，**不要擅自合并**。
- `marketplaces` 里的 `HD_ITEM_CREATE`、`HD_SUPPLY_CHAIN` 是 Home Depot 模板导出功能的两个子平台（没有批次、没有字段规则），不在本次交接范围，忽略即可。
- 这一层现在只有两处在被生成链读：`wf2_prepare_batch`（按 `internal_category_code` 关联 `marketplace_categories`，旧列，不能删）和 `resolve_marketplace_category`；`mapping_*` 系列函数属于已搁置的模板导出，忽略即可。

## 7. 与字段规则的关系

`field_rules_resolve(marketplace, category, item_type)` 的范围继承是：**品类 > 类目 > Default**（内容类设置）；平台硬规则（字数、条数、HTML 模板）则"先看平台再看 Global"。所以新增类目/品类时：先保证 `erp_category_map` 能把产品分进去 → `pim_taxonomy` 自动出现 → 在 Field Prompt Manager 的左侧树里就看得到，没有专门规则时自动继承上一层。详见 `05`。

## 8. 通用适配点

| 可复用件 | 说明 |
|---|---|
| "规则即数据"的两阶段解析（精确文本 → 带条件的精修 → 兜底） | 任何"外部分类 → 内部分类"都是这个形状；条件列（正则 + 有无子件 + 描述）通用 |
| `erp_taxonomy_diff()` 变更预演 | 改规则前看影响面，换规则零差异再切换（`sql/167` 就是这么切的） |
| 范围继承（具体优先、没改的项沿用上层） | 对任何"多维度配置 + 默认值"都适用，见 05 |
| `pim_taxonomy_sync()` 自动补清单 | 新分类先自然出现，规则后补 |

## 9. 已知问题 / 注意

- 10 个产品没有 ERP 类目 → 没有类目就走不到类目级规则，只走平台默认。
- `Other` 品类占比不小；`Lighting` 等类目在字段规则里存在（Wholesale）但目前没有对应产品。
- 迁移编号有重复（`145_review_table.sql` 与 `145_field_prompt_scopes.sql` 等，互不依赖）。
