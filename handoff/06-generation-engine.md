# 06 · 文案生成引擎（Marketplace Copy Generation + `listing-api`）

> **一句话**：粘贴型号 → 建批次 → 一个"轮询链"每轮取 3 个条目 → 每个条目按字段规则并行跑各字段（Call 1 规划 + Call 2 写作）→ 结果写进 `batch_items.ai_responses`。Wholesale 在此之前多一个 Call 0（collection 名称+文案，见 `extra-modules/08-wholesale-and-content-import.md`）。

## 1. 位置

| 项 | 值 |
|---|---|
| 页面 | `/listing-generator`（Marketplace Copy Generation，`web/listing-generator.html`，约 150 KB 内联脚本 + `listing-generator/guide.html`）；Copy Table 的 "+ New batch" 也能发起批次（见 07）；Wholesale 见 `extra-modules/08-wholesale-and-content-import.md` |
| 后端 | Edge Function `listing-api`（约 4000 行；**所有生成/审核/导出动作的唯一入口**，浏览器只认这个 URL） |
| 核心表 | `batches`（540）、`batch_items`（4314；`ai_responses` JSONB 存全部调用记录）、`batch_issues`、`batch_field_values`、`batch_collections` |
| 核心 SQL | `wf2_prepare_batch`、`wf2_next_items`、`wf2_field_context`、`wf2_write_result`、`wf2_link_color_followers`、`wf2_acquire/release_lease`、`wf2_flag_unprocessable`、`wf2_batch_status`、`ai_facts_fill`、`item_uses_field_prompts` |
| 角色 | 发起批次：任何登录账号（**Wholesale 需 editor+**）；Payload Viewer、多平台测试：admin；`status/cancel/resume_chain`：任何登录账号 |

## 2. 页面（Marketplace Copy Generation）

![Generate](images/04-mcg-generate.jpg)

标签页：
- **Generate**：选 Marketplace（六个营业平台）+ 粘贴型号（每行一个，**一批最多 150 个**，去重；分隔符可以是换行/逗号/分号/制表符）+ **Generate**；"View Table ↗" 跳到 Copy Table；"Resume a batch" 用批次号找回；admin 可勾 "Test several marketplaces at once"（每个勾选的平台各开一批）。
- **Collection Names**：生成/上传各平台的 **collection 名称**（见 §8）。
![Collection Names](images/04b-mcg-collection-names.jpg)
- **Payload Viewer**（admin）：选批次 → 选型号 → 看这个条目**实际发给 OpenAI 的内容**（模型+请求设置、各调用的 system/user、原始返回）。Copy Table 里有按格子看的版本（07）。
![Payload Viewer](images/04c-mcg-payload-viewer.jpg)
- **Upload Catalog**（已退役）：只剩一句"产品资料现在来自 ERP，请到 ERP Catalog 页上传"的链接，和一个折叠的 "Create a set from the naming rule"（按 `root*2/*3/*2PW/*3PW` 命名规则创建缺失的套装主型号，`wf0_create_bundle_master`）。
![Upload Catalog 已退役](images/04d-mcg-upload-catalog-retired.jpg)
- **Extract Data**：一个"不调用 AI"的特殊 marketplace（`EXTRACT`）：admin 在这里勾选要导出的**事实/属性**（+是否带 R2 图片链接，存 `extract_data_config`），之后用 "Marketplace = Extract Data" 跑批次，每个型号返回一段紧凑 JSON（`{"facts":…,"attributes":…,"image_link":…}`）放在 Product Description 列，CSV 一格就是一个型号的全部数据。
![Extract Data](images/04e-mcg-extract-data.jpg)

## 3. 批次生命周期（技术）

```
start ─ 校验 marketplace(必须是 6 个之一，否则 400) ─ 规范化型号(≤150) ─ 生成批次号 ─ wf2_prepare_batch
      ─ (created_by_name) ─ wf2_link_color_followers ─ spawnRound(0)
process(链) : guardedProcess(取租约) → handleProcess(一轮) → 还有 PENDING 则 spawnRound(chain+1)
status/cancel/resume_chain : 页面轮询进度；卡住时 stall-watch.js 调 resume_chain
```

要点：
- **`start` 立即返回**（< 1 秒）；真正的工作在后台链里：`spawnRound` 通过 `fetch` 调**自己**的 `process` 动作，并用 `EdgeRuntime.waitUntil` 保活（v134 起 `process` 只接受带 service key 的内部调用，见 `01b` §3）。页面只轮询 `status`（`wf2_batch_status`）。
- **一轮的预算**：`ROUND_BUDGET_MS=25s`；每轮取 `ITEMS_PER_ROUND=3` 个条目，`ITEM_CONCURRENCY=3` 并行；链最长 `MAX_CHAIN=200` 轮；连续失败 `MAX_ROUND_ERRORS=5` 轮后放弃（批次保持 PENDING，可恢复）。
- **租约（lease，`sql/116`）**：同一批次同一时刻只有一条链在跑（`LEASE_SECONDS=180`）；`resume_chain` 在有活链时什么都不做，所以对健康批次点它无害。
- **每个批次独立绑定 `batch_id`**：两个人同时提交不会互相捡到对方的活。
- 每轮开头：`wf2_apply_selection`（把 Selection Guide 对每个产品的判断记进 `selection_result`，**只提示审核者，不拦截生成**——粘贴型号本身就是明确请求）→ `wf2_flag_unprocessable`（把永远无法生成的条目——没有类目规则等——标成 `FAILED`，原因 `NO_MAPPING_FOR_CATEGORY`；字段模式的条目不受影响）→ Wholesale 先跑 Call 0。
- 每轮结尾：`wf2_log_missing_models`（不在目录里的型号变成可见的 `Product Not Found`）、`wf2_claim_failed_items`、`wf2_batch_status`。
- **条目状态**（`workflow2_status`）：`PENDING` → `GENERATED` / `FAILED` / `NEEDS_REVIEW`。`batches.status` 基本一直是 `IN_PROGRESS`（只有 `CANCELLED` 会变），**不要用它判断批次是否完成**，用 `wf2_batch_status`。

## 4. 一个条目怎么处理（字段模式）

1. `wf2_next_items(batch, 3)`：取 3 个 `PENDING` 且不是颜色变体 follower 的条目；返回照片 key、组件照片、`selection_result` 等；**不再要求有 Prompt Manager 的 prompt**（`sql/177`：`item_uses_field_prompts()` 为真的条目 `write_prompt=null` 照样放行）。
2. `wf2_field_context(batch, item_ids)`：对每个条目读规则 `field_rules_resolve(平台, 类目, 品类)`（`rules_from` 可借用别的平台规则）+ 事实 + 品牌语气 + 选择规则 + 类目偏好 JSON。**只在平台的 '*'.`use_field_prompts` 为真且至少有一个字段启用时返回**。
3. **事实 `facts`** = `v_product_for_ai`（只读白名单列：描述、长描述、特点、面料、尺寸、重量、产地、collection、selling_features、collection_marketing_copy…）∪ `marketplace_collection_name`（`collection_marketplace_names.final_name`，没有就是 `【collection name placeholder】`）经 **`ai_facts_fill`**（套装处理，§5）；**属性 `attributes`** = `v_product_facts`（`product_attributes` 里按 `canonical_fields` 的值，含 `filter_style`、`assembly_required` 等）。
4. `listing-api.processFieldItem`：`fieldList(config)` 取启用的字段（`FIELD_ORDER`：product_name、item_highlight、product_description、feature_bullets，其余按字母序）→ `Promise.all(runField)` 并行 → 任何字段出错整条 `failed` → 否则拼出 `parsed`（描述按 `assembly` 拼 HTML）→ `wf2_write_result` 写入。
5. **`wf2_write_result` 写入的内容**（`batch_items.ai_responses`）：`last_raw`、`last_parsed`（各字段最终值）、`sent_system_prompt`/`sent_user_message`（所有字段的调用文本，按 `### <字段>` 分节拼成一段）、`last_model_config`（`{mode:'fields', version:{范围:版本}, fields:{字段:模型}}`）、`last_selection_*`（Call 1 的原始/解析/发送内容；plan_record 字段的记录在顶层）、`last_validation`、`last_called_at`。
6. 结果只写 Supabase（`wf2_write_result`）。v136 起代码里没有任何 Airtable 镜像；旧的 `generation_items`/`generation_batches` 两张镜像表已在 `sql/180` 删除（备份在 `_bak_generation_*`）。

模型调用（`callLLM`）：OpenAI Chat Completions，`response_format: json_schema, strict: true`；失败重试：`OPENAI_RETRIES=3`，429/5xx 按 retry-after 与 1.5/3/6 秒指数退避加抖动（最多 20 秒），单次请求 120 秒超时；`callLLMWithRetries` 再外包一层（最多 2 次，带图失败会无图再试一次）。

## 5. 套装怎么读（2026-11-24 新逻辑，`sql/174–176`）

读取事实时（`wf2_field_context`、`field_test_context` 里都调用 `ai_facts_fill(product_id, facts)`）：
- 条件：产品在 `erp_catalog_raw` 里的 `MASTER` 行 `Single (2)='False'`（套装主型号）。
- **总是加 `set_pieces`**：`{组件型号: {item_type, quantity, attributes}}`（`attributes` 是该组件在 `v_product_facts` 里的属性，如座宽/扶手高；这些原来在 `bundle_components` 里；`quantity` 取自 `product_relations.quantity`）。
- **且当它的 `Bullet Point 2` 为空时**，下列事实中**为空**的每一项变成 `{组件型号: 值}`（组件没有值的写空字符串；所有组件都没有则保持空）：`description`、`long_description`、`setup_size_raw`、`carton_dimension_raw`、`cbf`、`gross_weight`、`net_weight`、`features`、`fabric_color`、`fabric_content`、`fabric_cleaning_code`、`fabric_type`、`country_of_origin`、`selling_features`。例：5919-71*5 的 `fabric_type` = `{"5919S":"Textured","5919-71B":"","5919-71T":""}`。
- 套装自己有 `Bullet Point 2` 的 → 按原样读，不补（用户定的规则）。
- **不存库**：库里的 `features` 就是 ERP 的 Bullet Point。`product_info_master.bundle_components` 已删除。
- 规则侧见 05 §4。

## 6. 颜色变体 follower（`sql/114`，2026-10-15）

同批次里**只差颜色**的型号：只有第一个（字母序最小）跑完整 Call 1+Call 2，其余（follower）等它 `GENERATED` 后，用**一次"改色"调用**（`COLOR_ADAPT_SYSTEM` + 已批准文案 + 自己的事实）生成同结构文案；Wholesale 的 plan 里 `attributes.color` 会按新颜色重选。
- 判定很保守：同 `variant_group_key`、同类目/品类/mapping/模板、颜色不同、型号只在一个 ≤5 字符区域不同、description 与 fabric_type 相同、去掉各自颜色词后的 features 相同。真实目录里约一半"颜色变体"过不了，这些各自正常生成。
- 主型号失败或 Wholesale `review_required` 时，follower 自动放回正常路径（`wf2_release_followers`）；页面**没有开关**（用户要求默认开），`start` 请求带 `color_followers:false` 才关。
- `sql/177` 之后 follower 不再需要 Prompt Manager prompt：模型默认 `gpt-6-luna`，输出 schema 由第一个型号文案的键/形状现算（`schemaFromCopy`）；**没有长度校验**。这段只做过单元测试（schema 生成），**没有在线上跑过没有 prompt 的 follower**——这是唯一没完整验证的路径。
- 没做：照片不给改色调用；plan 里除 `attributes.color` 外的颜色字眼不改；Copy Table 的人工修改不会传给 follower（仍复制主型号的 AI 原文）。

## 7. 其他"marketplace"

| 名称 | 代码 | 行为 |
|---|---|---|
| **Website** | `WEB`（批次前缀 WE，历史 55 批） | **不调用 AI**：`handleProcessWebsite` 在代码里把 `product_info_master` 的描述/特点/尺寸等拼成网站描述（`buildWebsiteProductDescription`），已不在界面里 |
| **Extract Data** | `EXTRACT` | 见 §2；不调用 AI |
| **website-wholesale** | 自定义（前缀 WS） | 永久自定义 marketplace，不放进 `MARKETPLACE_CODE`（`handleStart` 对它多做一步 `wf0_ensure_marketplace`）；见 `extra-modules/08-wholesale-and-content-import.md` |
| 其余五个 | `WFAIR/AMZLEX/HD/OVSTK/WMDV`（前缀 WF/AM/HD/OV/WM）；`WFAIR_LA` 在映射里但无人使用 | 字段模式 |

> `marketplaces` 表里还留着一批 `Home Depot-test…1103`、`Wayfair-test…`、`Overstock-test1030/testset1102` 等**测试平台行**，是历史垃圾（`handleStart` 已拒绝这些名字）。

## 8. Marketplace Collection Names（标题的第一个词）

- 每个产品有内部 `collection_name`（ERP）；**各平台的标题要用该平台自己的 collection 名**（不同平台同一 collection 名称不同、且同平台内不能重名）。
- `collection_marketplace_names`（819 行，其中 761 行有人工确认的 `final_name`；产品里共 595 个不同的 `collection_name`，2026-11-24）：`Collection Names` 标签页可 **Generate**（用 `collection_name_prompt` 这个共享提示词让 AI 起名，`gpt-6-luna`，每次最多 `MAX_NAME_ATTEMPTS=4`，名字里含 "Collection"（`BANNED_WORD_RE`）、或与已有名字**冲突**的会被拒并带原因重试）或 **Upload**（粘贴/上传已有名字，`stage_collection_upload` 暂存 → `confirm_collection_names` 落库）。
- 生成时事实里的 `marketplace_collection_name` = 已确认的 `final_name`，否则 `【collection name placeholder】`（**故意的，别当 bug**）。
- 用户 2026-10-13 明确：**这条链没死，保留**（标题第一个词就是它；删了会让标题全变占位符）。除非先改标题格式，再验证标题，才能考虑删。

## 9. 特别点 / 用户要求

- 现在**所有**生产平台都走字段模式；`listing-api` 里的旧"整套 prompt"路径代码还在（`handleProcess` 后半段，`wf2_next_items` 对旧流程范围仍要求 prompt），但**线上不会走到**——清理它是后续事项（见 13）。
- **没有长度强校验**：线上 Secret `WORD_VALIDATION=0`（2026-11-24 核对；代码默认是开，`runValidationWithRetries`，所以这个 Secret 不能删）。用户已声明不要把"长度没强制"当问题；长度只是给模型的目标。
- 批次创建者 `created_by_name`（`sql/148`）用于 Copy Table 的 "All creators" 过滤；431 个旧批次的 `created_by_name` 为空（页面显示 unknown）。
- **Airtable 已整体清理**（2026-11-24，listing-api v136 + `sql/180`）：生成链不再依赖它，响应里也没有 `airtable_*` 字段；`start`/`status`/`cancel` 请求里页面带来的 `airtable_batch_id` 会被忽略。
- 照片规则、选择规则、品牌语气、类目偏好分别见 04、05。

## 10. 通用适配点

| 可复用件 | 说明 |
|---|---|
| **"立即返回 + 自调用轮询链 + 租约 + 页面 stall-watch 恢复"** | 在没有队列/后台 worker 的无服务器环境里跑长任务的完整模板；`waitUntil` + 自调用 + 租约防重 |
| `wf2_next_items` 取活 + `wf2_write_result` 写结果 | "取一批 PENDING → 并行处理 → 写回"的通用 worker 骨架，状态机在库里 |
| 事实白名单视图 + `ai_facts_fill` 读取时补空 | 想给模型"完整信息"又不想往库里写派生值时的做法（派生值永远现算，来源永远只有 ERP） |
| 字段并行、全有或全无的条目结果 | 保证一个条目要么完整要么明确失败；失败原因落在 `ai_responses` |
| 颜色变体"主从 + 改写" | 对"一组高度相似产品"的通用降本方法（只对第一个做重活） |
| 把每次调用的 system/user/model/version 全部存进条目 | 事后可审计、可复现、可做"发给 API 的内容"这类 admin 视图 |

## 11. 验证与已知问题

- 验证入口：Field Prompt Manager 的 Test（不落库）、`Payload Viewer`、`Copy Table → Sent to the API`；SQL 级回滚演练（`do $$ … raise exception … $$`）。
- 目前 FAILED 1096 条里很大一部分是历史问题（缺类目规则、缺照片、旧 prompt 报错）；常见当前失败：`no product photo in R2 …`（字段要求带图而没有照片）、`required facts for Call 1 are empty`（`plan_required_any_of` 的事实全空）。
- `process` 动作只接受函数自己的内部调用（v134；此前无鉴权），见 `01b` §3、§8。
- 部署 `listing-api`：`python scripts/deploy_function.py listing-api supabase/functions/_shared/marketplaces.ts`（v136 起只需要这一个共享文件；漏带会 400 `Module not found`）。
