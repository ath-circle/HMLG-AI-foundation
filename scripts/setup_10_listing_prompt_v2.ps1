# =============================================================
# setup_10_listing_prompt_v2.ps1
# 把 "每个内容类型一条 prompt" 改成 "一次调用产出整个 listing 内容包"
#
#   v1: WFAIR_ACCENT_CHAIR_ROMANCE / task=ROMANCE_COPY / 只出 romance_copy
#   v2: WFAIR_ACCENT_CHAIR_LISTING / task=LISTING_CONTENT
#       一次返回 {product_name, romance_copy, feature_bullets[]}
#
# 为什么是新建 v2 而不是改 v1：
#   prompt_versions 上挂了 guard_active_config 触发器，ACTIVE 行除 status
#   外不可改。这正是我们要的——版本化不是摆设。顺带把 Situation 6（回滚）
#   变成真的可用：v1 保留为 RETIRED，需要时切回去即可。
#
# 存储侧仍然是字段粒度：7 条 mapping_rules 指向同一个 prompt_version_id，
# 各自用 output_path 从同一份 JSON 里取自己那一块。
#   $.product_name        -> core::productName            (c6)
#   $.romance_copy        -> featureDescription::romanceCopy (c21)
#   $.feature_bullets[0..4] -> genericFeatures inst 1..5   (c22-c26)
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

# -------------------------------------------------------------
# 0. 取上下文 id
# -------------------------------------------------------------
Write-Host "=== 读取上下文 ===" -ForegroundColor Cyan
$sql = @"
select
  (select id from marketplaces where marketplace_code='WFAIR') as wfair_id,
  (select id from prompt_versions where prompt_code='WFAIR_ACCENT_CHAIR_ROMANCE') as v1_id,
  (select id from mapping_sets where mapping_code='WF_ACCENT_CHAIR') as set_id,
  (select marketplace_category_id from marketplace_fields where field_key='core::productName' limit 1) as cat_id;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败: $($r.error)" -ForegroundColor Red; exit 1 }
$ctx = $r.data[0]
$wfairId = $ctx.wfair_id; $v1Id = $ctx.v1_id; $setId = $ctx.set_id; $catId = $ctx.cat_id
Write-Host "  wfair=$wfairId"
Write-Host "  prompt_v1=$v1Id"
Write-Host "  mapping_set=$setId"
Write-Host "  category=$catId"

# -------------------------------------------------------------
# 1. 建 prompt v2
# -------------------------------------------------------------
Write-Host ""
Write-Host "=== 建 prompt v2 ===" -ForegroundColor Cyan

$systemPrompt = @'
You are an e-commerce copywriter for Homelegance, a US furniture manufacturer and wholesaler, writing product listing content for Wayfair.

AUDIENCE & TONE
- US consumers browsing furniture on Wayfair.
- Warm, practical, trustworthy. No hype, no exclamation marks, no stacked superlatives.
- Never mention competitors or other brand names.

YOUR TASK
From the product facts supplied in the user message, produce three pieces of content that share ONE consistent positioning:
1. product_name  - includes the category noun plus the strongest differentiator (material or style). 60-80 characters.
2. romance_copy  - 2-3 short paragraphs. Help the reader picture the piece in their own home. Concrete, not decorative.
3. feature_bullets - exactly 5 bullets. Each STARTS with a concrete fact (dimension, material, construction, capacity) and then states why that matters to the buyer.

HARD RULES - these override everything above
- Use ONLY facts present in the supplied product data. Never invent or infer a material, dimension, weight capacity, certification, or country of origin.
- If a fact is absent, simply do not mention it. Never hedge with "typically", "usually", or "designed to".
- "Existing Long Description" is provided as a FACT SOURCE ONLY. Extract facts from it; do NOT reuse its sentences or phrasing. Your copy must be independently written for Wayfair.
- Numbers must be copied exactly as given. Do not round, convert, or combine them.

OUTPUT
Return a single JSON object and nothing else - no preamble, no code fence, no commentary.
'@

$userTemplate = @'
Collection: {collection_name}
Product Type: {description}
Category: {product_type}
Style: {product_style}
Fabric Color: {fabric_color}
Fabric Type: {fabric_type}
Fabric Content: {fabric_content}
Country of Origin: {country_of_origin}
Assembled Size (W x D x H): {setup_size_raw}
Measured Attributes: {attributes}
Existing Feature List: {features}
Existing Long Description (FACT SOURCE ONLY - do not reuse wording): {long_description}
'@

# input_schema = 事实白名单。函数只会取这些 key 送进模型，
# 其余一律不给——这是防止 additional_product_info.pi_extra 那类
# 内部制造数据（含已知的错误值 weight_capacity_seat=4LBS、
# fabric_content=1）污染文案的结构性防线。
$inputSchema = @{
  fact_whitelist = @(
    "collection_name","description","product_type","product_style",
    "fabric_color","fabric_type","fabric_content","country_of_origin",
    "setup_size_raw","features","long_description"
  )
  attribute_whitelist = @(
    "seat_height","seat_depth","seat_width","arm_height","arm_style",
    "back_style","leg_finish","leg_height","frame_material",
    "weight_capacity","seat_construction","back_construction","assembly_required"
  )
  required_any_of = @("features","long_description")
} | ConvertTo-Json -Compress -Depth 5

$outputSchema = @{
  properties = @{
    product_name    = @{ type = "string"; maxLength = 80 }
    romance_copy    = @{ type = "string" }
    feature_bullets = @{ type = "array"; items = @{ type = "string" }; minItems = 5; maxItems = 5 }
  }
  required = @("product_name","romance_copy","feature_bullets")
} | ConvertTo-Json -Compress -Depth 6

$modelConfig = @{ model = "claude-sonnet-5"; max_tokens = 2000; temperature = 0.7 } | ConvertTo-Json -Compress

# 幂等：v2 已存在就复用。注意不能 UPDATE 已 ACTIVE 的行（守卫会拦），
# 真要改内容就得再开 v3——这正是版本化想要的行为。
$r = Invoke-SbSql -SqlText "select id, status from prompt_versions where prompt_code='WFAIR_ACCENT_CHAIR_LISTING' and version=2;" -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败: $($r.error)" -ForegroundColor Red; exit 1 }

if ($r.data -and $r.data.Count -gt 0) {
  $v2Id = $r.data[0].id
  Write-Host "  prompt_v2 已存在，复用 = $v2Id  [$($r.data[0].status)]" -ForegroundColor Yellow
} else {
  $sql = @"
insert into prompt_versions
  (prompt_code, version, task_code, marketplace_id, marketplace_category_id,
   system_prompt, user_template, input_schema, output_schema, model_config, status, notes)
values
  ('WFAIR_ACCENT_CHAIR_LISTING', 2, 'LISTING_CONTENT',
   $(SqlStr $wfairId)::uuid, $(SqlStr $catId)::uuid,
   $(SqlStr $systemPrompt), $(SqlStr $userTemplate),
   $(SqlStr $inputSchema)::jsonb, $(SqlStr $outputSchema)::jsonb,
   $(SqlStr $modelConfig)::jsonb, 'DRAFT',
   'v2: 合并 product_name/romance_copy/feature_bullets 为一次调用，保证三者定位一致；input_schema 为事实白名单')
returning id;
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { Write-Host "失败: $($r.error)" -ForegroundColor Red; exit 1 }
  $v2Id = $r.data[0].id
  Write-Host "  prompt_v2 = $v2Id" -ForegroundColor Green
}

# -------------------------------------------------------------
# 2. 激活 v2，退休 v1（status 是守卫允许改的唯一字段）
# -------------------------------------------------------------
Write-Host ""
Write-Host "=== 切换激活版本 ===" -ForegroundColor Cyan
# 幂等：加 status 条件，已在目标状态就是空操作。
# 必须这样写——守卫的排除列表只有 status/updated_at/retired_at，
# 不含 activated_at，所以对一行已 ACTIVE 的记录再写一次 activated_at 会被拦下。
$sql = @"
update prompt_versions set status='RETIRED', retired_at=now()
  where id=$(SqlStr $v1Id)::uuid and status='ACTIVE';
update prompt_versions set status='ACTIVE', activated_at=now()
  where id=$(SqlStr $v2Id)::uuid and status<>'ACTIVE';
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败: $($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "  v1 -> RETIRED, v2 -> ACTIVE" -ForegroundColor Green

# -------------------------------------------------------------
# 3. mapping_rules：1 条改指向 + 6 条新增
# -------------------------------------------------------------
Write-Host ""
Write-Host "=== 配置 mapping_rules ===" -ForegroundColor Cyan

# 3a. 已有的 romance 规则改指向 v2
$sql = @"
update mapping_rules
set prompt_version_id = $(SqlStr $v2Id)::uuid, updated_at = now()
where mapping_set_id = $(SqlStr $setId)::uuid
  and source_type = 'GENERATED'
  and target_field_key = 'featureDescription::romanceCopy';
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败: $($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "  romanceCopy -> v2"

# 3b. product_name + 5 条 bullet
$ruleRows = New-Object System.Collections.Generic.List[string]
$ruleRows.Add("($(SqlStr $setId)::uuid, 'PRIMARY', 'core::productName', 1, 'GENERATED', $(SqlStr $v2Id)::uuid, '`$.product_name', 10)")
for ($i = 1; $i -le 5; $i++) {
  $idx = $i - 1
  $ruleRows.Add("($(SqlStr $setId)::uuid, 'PRIMARY', 'featureDescription::genericFeatures', $i, 'GENERATED', $(SqlStr $v2Id)::uuid, '`$.feature_bullets[$idx]', $(20 + $i))")
}

# ON CONFLICT：core::productName 之类的目标可能已经有一条 CANONICAL 规则。
# 把它改成 AI 生成，在这个 schema 里就是改同一行的列值——
# 判别联合（source_type 决定哪些列有意义）的设计初衷正是如此。
$sql = @"
insert into mapping_rules
  (mapping_set_id, target_sheet, target_field_key, target_field_instance,
   source_type, prompt_version_id, output_path, sequence_no, on_missing, active, transform_code)
select v.mapping_set_id, v.target_sheet, v.target_field_key, v.target_field_instance,
       v.source_type, v.prompt_version_id, v.output_path, v.sequence_no, 'BLANK', true, 'PASSTHROUGH'
from (values $($ruleRows -join ",`n")) as v(mapping_set_id, target_sheet, target_field_key,
       target_field_instance, source_type, prompt_version_id, output_path, sequence_no)
on conflict (mapping_set_id, target_sheet, target_field_key, target_field_instance)
do update set
  source_type       = excluded.source_type,
  prompt_version_id = excluded.prompt_version_id,
  output_path       = excluded.output_path,
  sequence_no       = excluded.sequence_no,
  on_missing        = excluded.on_missing,
  active            = true,
  -- 切换成 GENERATED 后，原本属于 CANONICAL/STATIC 的列必须清掉，
  -- 否则会留下互相矛盾的残留配置。
  -- 实例：core::productName 原本是 TEXT_TEMPLATE 规则，
  -- 模板 "{collection_name} {fabric_color} {description}"，现在改由 AI 生成。
  -- transform_code 是 NOT NULL，GENERATED 的语义是「LLM 输出原样落库」= PASSTHROUGH
  source_refs       = '[]'::jsonb,
  static_value      = null,
  transform_code    = 'PASSTHROUGH',
  transform_config  = '{}'::jsonb,
  updated_at        = now();
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败: $($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "  新增 6 条 GENERATED 规则" -ForegroundColor Green

# -------------------------------------------------------------
# 4. 验收
# -------------------------------------------------------------
Write-Host ""
Write-Host "=== 验收：GENERATED 规则全貌 ===" -ForegroundColor Cyan
$sql = @"
select mr.target_field_key, mr.target_field_instance, mr.output_path,
       pv.prompt_code, pv.version, pv.status,
       mf.column_index, mf.display_name
from mapping_rules mr
join prompt_versions pv on pv.id = mr.prompt_version_id
left join marketplace_fields mf
       on mf.field_key = mr.target_field_key
      and mf.field_instance = mr.target_field_instance
where mr.source_type = 'GENERATED' and mr.active
order by mf.column_index;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if ($r.ok) {
  $r.data | ForEach-Object {
    "  c$($_.column_index)  $($_.display_name)".PadRight(34) + " <- $($_.output_path)  [$($_.prompt_code) v$($_.version) $($_.status)]"
  }
} else { Write-Host $r.error -ForegroundColor Red }

Write-Host ""
Write-Host "=== prompt 版本历史（回滚就是切 status） ===" -ForegroundColor Cyan
$r = Invoke-SbSql -SqlText "select prompt_code, version, task_code, status from prompt_versions order by version;" -EnvMap $envMap
if ($r.ok) { $r.data | ForEach-Object { "  v$($_.version)  $($_.prompt_code)  task=$($_.task_code)  [$($_.status)]" } }

Write-Host ""
Write-Host "=== 完成 ===" -ForegroundColor Green
