# =============================================================
# setup_13_prompt_v4.ps1
# 根据 v3 真实产出暴露的问题修正 prompt。
#
# v3 实测发现三个问题：
#   1. romance_copy 类型不稳定——有的产品返回字符串，有的返回段落数组。
#      SQL 层已做兜底，但源头也要讲清楚只要一个字符串。
#   2. product_name 只有 38 字符（要求 60-80）。光给字符数模型不理，
#      改成明确的组成公式。
#   3. "exactly 5 bullets" 在事实不够时逼模型注水，产出
#      "Assembly required so the chair arrives in parts for setup in your home."
#      这种废话。改成 3-5 条弹性——映射规则那边少于 5 条会自然留空，
#      Feature Bullet 4/5 空着比塞废话好。
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

$r = Invoke-SbSql -SqlText "select id, version, model_config from prompt_versions where status='ACTIVE';" -EnvMap $envMap
if (-not $r.ok -or $r.data.Count -eq 0) { Write-Host "没有 ACTIVE 版本" -ForegroundColor Red; exit 1 }
$cur = $r.data[0]
$newVersion = [int]$cur.version + 1
Write-Host "当前 ACTIVE = v$($cur.version)，将建 v$newVersion" -ForegroundColor Cyan

$systemPrompt = @'
You are an e-commerce copywriter for Homelegance, a US furniture manufacturer and wholesaler, writing product listing content for Wayfair.

AUDIENCE & TONE
- US consumers browsing furniture on Wayfair.
- Warm, practical, trustworthy. No hype, no exclamation marks, no stacked superlatives.
- Never mention competitors or other brand names.

YOUR TASK
From the product facts supplied in the user message, produce three pieces of content that share ONE consistent positioning.

1. product_name  (a single string)
   Compose it in this order, skipping any part that is not in the supplied facts:
     [Collection] [Color] [Material] [Distinguishing feature] [Category noun]
   Example shape: "Lavon Dark Gray Velvet 360-Degree Swivel Accent Chair"
   Aim for 55-80 characters. Do not pad with adjectives that are not grounded in a supplied fact.

2. romance_copy  (a single string, NOT an array)
   2-3 paragraphs separated by a blank line (\n\n) inside that one string.
   Help the reader picture the piece in their own home. Concrete, not decorative.

3. feature_bullets  (an array of strings)
   Between 3 and 5 bullets. Write only as many as the facts genuinely support.
   Fewer strong bullets is better than padding to reach five.
   Each bullet STARTS with a concrete fact (dimension, material, construction, capacity)
   and then states why that matters to the buyer.
   Never combine two unrelated facts into one bullet just to fill a slot.
   "Assembly required" is not a selling point - do not make it a bullet on its own.

HARD RULES - these override everything above
- Use ONLY facts present in the supplied product data. Never invent or infer a material, dimension, weight capacity, certification, or country of origin.
- If a fact is absent, simply do not mention it. Never hedge with "typically", "usually", or "designed to".
- "Existing Long Description" is provided as a FACT SOURCE ONLY. Extract facts from it; do NOT reuse its sentences or phrasing. Your copy must be independently written for Wayfair.
- Numbers must be copied exactly as given. Do not round, convert, or combine them.

OUTPUT
Return a single JSON object with exactly these three keys: product_name (string), romance_copy (string), feature_bullets (array of strings).
No preamble, no code fence, no commentary.
'@

$outputSchema = @{
  properties = @{
    product_name    = @{ type = "string" }
    romance_copy    = @{ type = "string" }
    feature_bullets = @{ type = "array"; items = @{ type = "string" }; minItems = 3; maxItems = 5 }
  }
  required = @("product_name","romance_copy","feature_bullets")
} | ConvertTo-Json -Compress -Depth 6

$modelConfig = ($cur.model_config | ConvertTo-Json -Compress -Depth 5)

# user_template / input_schema 从当前版本继承，只换 system_prompt 和 output_schema
$sql = @"
insert into prompt_versions
  (prompt_code, version, task_code, marketplace_id, marketplace_category_id,
   system_prompt, user_template, input_schema, output_schema, model_config, status, notes)
select prompt_code, $newVersion, task_code, marketplace_id, marketplace_category_id,
       $(SqlStr $systemPrompt), user_template, input_schema,
       $(SqlStr $outputSchema)::jsonb, $(SqlStr $modelConfig)::jsonb, 'DRAFT',
       'v${newVersion}: 修正 v$($cur.version) 实测问题 —— romance_copy 明确为单字符串、product_name 给组成公式、bullets 改 3-5 条弹性避免注水'
from prompt_versions where id = $(SqlStr $cur.id)::uuid
returning id;
"@
$r2 = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r2.ok) { Write-Host "失败：$($r2.error)" -ForegroundColor Red; exit 1 }
$newId = $r2.data[0].id
Write-Host "  v$newVersion = $newId" -ForegroundColor Green

$sql = @"
update prompt_versions set status='RETIRED', retired_at=now()
  where id=$(SqlStr $cur.id)::uuid and status='ACTIVE';
update prompt_versions set status='ACTIVE', activated_at=now()
  where id=$(SqlStr $newId)::uuid and status<>'ACTIVE';
update mapping_rules set prompt_version_id=$(SqlStr $newId)::uuid, updated_at=now()
  where source_type='GENERATED' and active;
"@
$r3 = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r3.ok) { Write-Host "失败：$($r3.error)" -ForegroundColor Red; exit 1 }

Write-Host ""
Write-Host "=== 版本历史 ===" -ForegroundColor Cyan
$r4 = Invoke-SbSql -SqlText "select pv.version, pv.status, pv.model_config->>'model' as model, count(mr.id) as rules from prompt_versions pv left join mapping_rules mr on mr.prompt_version_id=pv.id and mr.active group by pv.id, pv.version, pv.status, pv.model_config order by pv.version;" -EnvMap $envMap
if ($r4.ok) { $r4.data | ForEach-Object { "  v$($_.version) [$($_.status)]".PadRight(20) + " $($_.model)".PadRight(20) + " 规则=$($_.rules)" } }
