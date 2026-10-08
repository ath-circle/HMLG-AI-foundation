# =============================================================
# test_prompt_publish.ps1
# 验证 prompt_publish / prompt_rollback / prompt_current 三个函数。
# 同时用「只留 {features} 和 {long_description} 两个卡槽」这个真实需求
# 发布 v6，检验精简后的效果。
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

function Q($t) { SqlStr $t }
function Arr($items) {
  if (-not $items -or $items.Count -eq 0) { return "'{}'::text[]" }
  return "array[" + (($items | ForEach-Object { SqlStr $_ }) -join ",") + "]::text[]"
}

# -------------------------------------------------------------
# ① 先故意发一个错的：模板里有卡槽不在白名单
# -------------------------------------------------------------
Write-Host "=== ① 负面测试：卡槽不在白名单，应该被拒 ===" -ForegroundColor Cyan
$badModules = @{ instruction = "test" } | ConvertTo-Json -Compress
$sql = @"
select prompt_publish(
  'WFAIR_ACCENT_CHAIR_LISTING', 'WFAIR', 'UPH_ACCENT_CHAIR',
  $(Q $badModules)::jsonb,
  $(Q "Style: {product_style}`nFeatures: {features}"),
  $(Arr @('features')),
  $(Arr @()),
  $(Arr @('features')),
  '{}'::jsonb, '{}'::jsonb, 'negative test'
);
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if ($r.ok) {
  Write-Host "  没被拒！校验失效" -ForegroundColor Red
} else {
  $msg = ($r.error | ConvertFrom-Json).message
  Write-Host "  正确拒绝：" -ForegroundColor Green
  Write-Host "  $msg" -ForegroundColor DarkGray
}

# -------------------------------------------------------------
# ② 正式发布 v6：只保留 features + long_description
# -------------------------------------------------------------
Write-Host ""
Write-Host "=== ② 发布 v6（精简为 2 个卡槽）===" -ForegroundColor Cyan

$instruction = @'
You are an e-commerce copywriter for Homelegance, a US furniture manufacturer and wholesaler, writing product listing content for Wayfair.

AUDIENCE & TONE
- US consumers browsing furniture on Wayfair.
- Warm, practical, trustworthy. No hype, no exclamation marks, no stacked superlatives.
- Never mention competitors or other brand names.

YOUR TASK
From the product facts supplied in the user message, produce three pieces of content that share ONE consistent positioning.

1. product_name  (a single string)
   Lead with the most concrete identifying details you can find in the supplied facts
   (material, color, distinguishing feature), and end with the category noun.
   Aim for 55-80 characters. Do not pad with adjectives that are not grounded in a supplied fact.

2. product_description  (a single string, NOT an array)
   2-3 paragraphs separated by a blank line inside that one string.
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
- "Existing Long Description" is a FACT SOURCE ONLY. Extract facts from it; do NOT reuse its sentences, its phrasing, or its sequence of rooms/scenes. Your copy must be independently written.
- Numbers must be copied exactly as given. Do not round, convert, or combine them.

OUTPUT
Return a single JSON object with exactly these three keys: product_name (string), product_description (string), feature_bullets (array of strings).
No preamble, no code fence, no commentary.
'@

$optimization = @'
SEO:
- Cover the category term naturally; never stuff keywords.
- Use the material and style words a shopper would actually type.

AEO:
- Answer "what is this, who is it for, where does it go" directly.
- Put concrete facts where they are easy to extract, not buried in long sentences.

Conversion:
- Benefit-led wording: say what a spec means for the buyer.
- Short sentences. Avoid empty words like "amazing" or "perfect".
'@

$userTemplate = @'
Existing Feature List:
{features}

Existing Long Description (FACT SOURCE ONLY - do not reuse its wording or scene order):
{long_description}
'@

$modules = @{
  instruction              = $instruction
  optimization_preferences = $optimization
  few_shots                = ""
} | ConvertTo-Json -Compress -Depth 5

$outputSchema = @{
  type = "object"; additionalProperties = $false
  required = @("product_name","product_description","feature_bullets")
  properties = @{
    product_name    = @{ type = "string" }
    product_description    = @{ type = "string" }
    feature_bullets = @{ type = "array"; minItems = 3; maxItems = 5; items = @{ type = "string" } }
  }
} | ConvertTo-Json -Compress -Depth 8

$modelConfig = @{
  provider = "openai"; model = "gpt-5.4-mini"
  max_completion_tokens = 2000
  response_format = "json_schema"; schema_name = "listing_content"
} | ConvertTo-Json -Compress

$sql = @"
select prompt_publish(
  'WFAIR_ACCENT_CHAIR_LISTING', 'WFAIR', 'UPH_ACCENT_CHAIR',
  $(Q $modules)::jsonb,
  $(Q $userTemplate),
  $(Arr @('features','long_description')),
  $(Arr @()),
  $(Arr @('features','long_description')),
  $(Q $outputSchema)::jsonb,
  $(Q $modelConfig)::jsonb,
  'v6: 卡槽精简为 features + long_description'
) as result;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
$res = $r.data[0].result
Write-Host "  发布 v$($res.version)，$($res.rules_repointed) 条映射规则改指向" -ForegroundColor Green
Write-Host "  识别到的卡槽：$($res.slots -join ', ')" -ForegroundColor Green

# -------------------------------------------------------------
# ③ prompt_current 回显
# -------------------------------------------------------------
Write-Host ""
Write-Host "=== ③ prompt_current（回显给 Airtable 的内容）===" -ForegroundColor Cyan
$r = Invoke-SbSql -SqlText "select prompt_current('WFAIR_ACCENT_CHAIR_LISTING') as c;" -EnvMap $envMap
if ($r.ok) {
  $c = $r.data[0].c[0]
  "  prompt_code       : $($c.prompt_code)"
  "  version           : $($c.version)  [$($c.status)]"
  "  marketplace       : $($c.marketplace_code)"
  "  category          : $($c.category_code)"
  "  model             : $($c.model_config.provider)/$($c.model_config.model)"
  "  fact_whitelist    : $($c.input_schema.fact_whitelist -join ', ')"
  "  attr_whitelist    : $(if ($c.input_schema.attribute_whitelist.Count -eq 0) { '(空)' } else { $c.input_schema.attribute_whitelist -join ', ' })"
  "  可回滚版本        : $($c.available_versions -join ', ')"
  "  在用的映射规则数  : $($c.rules_using)"
}

Write-Host ""
Write-Host "=== ④ 版本历史 ===" -ForegroundColor Cyan
$r = Invoke-SbSql -SqlText "select version, status, model_config->>'model' as model, left(notes,50) as notes from prompt_versions where prompt_code='WFAIR_ACCENT_CHAIR_LISTING' order by version;" -EnvMap $envMap
if ($r.ok) { $r.data | ForEach-Object { "  v$($_.version) [$($_.status)]".PadRight(18) + " $($_.model)".PadRight(16) + " $($_.notes)" } }
