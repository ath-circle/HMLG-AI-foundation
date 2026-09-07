# =============================================================
# test_wf2_generate.ps1
# 端到端验证：wf2_next_items -> 真实 LLM 调用 -> wf2_write_result
# 用 PowerShell 跑通，证明 SQL 层正确，Edge Function 只是同样逻辑的搬运。
#
# 镜像 listing-api/index.ts 的两阶段流程（sql/52）：
#   有 item.select_prompt -> 先跑 SELECT（内容规划），成功后把
#   Content Plan 渲染进 {content_plan}，WRITE 阶段不再看原始 facts/photo。
#   没有 select_prompt，但 write_prompt 用到了 {content_plan} -> 判定为
#   配置不完整，直接判 FAILED，不静默降级成 "(none)"。
#   两者都不是 -> 走原本的单阶段 legacy 路径，逻辑完全不变。
#
# 需要 .env 里有 OPENAI_API_KEY
# =============================================================
param([string]$BatchId, [int]$Limit = 1)

. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

$apiKey = $envMap['OPENAI_API_KEY']
if (-not $apiKey) {
  Write-Host "缺少 OPENAI_API_KEY，请加到 .env" -ForegroundColor Red
  exit 1
}

if (-not $BatchId) {
  $r = Invoke-SbSql -SqlText "select id from batches where batch_code like 'TEST-WF2-%' order by created_at desc limit 1;" -EnvMap $envMap
  if (-not $r.ok -or $r.data.Count -eq 0) { Write-Host "找不到测试批次" -ForegroundColor Red; exit 1 }
  $BatchId = $r.data[0].id
}
Write-Host "batch_id = $BatchId" -ForegroundColor Cyan

# 与 listing-api 的 renderTemplate() 同逻辑，多了一个可选的 $contentPlan：
# 有值时 {content_plan} 渲染成格式化 JSON，其余占位符逻辑不变。
function Render-Template($tpl, $facts, $attributes, $contentPlan) {
  $attrParts = @()
  foreach ($p in $attributes.PSObject.Properties) {
    $a = $p.Value
    $unit = if ($a.u) { " $($a.u)" } else { "" }
    $val = if ($a.v) { $a.v } else { $a.n }
    $attrParts += "$($p.Name): $val$unit"
  }
  $attrText = $attrParts -join "; "

  $factParts = @()
  foreach ($p in $facts.PSObject.Properties) {
    if ($p.Name -eq 'features' -or $p.Name -eq 'long_description') { continue }
    if ($null -eq $p.Value) { continue }
    $v = if ($p.Value -is [array]) { $p.Value -join '; ' } else { $p.Value }
    $factParts += "$($p.Name): $v"
  }
  $factBundleText = $factParts -join "; "

  $planText = if ($null -ne $contentPlan) { $contentPlan | ConvertTo-Json -Depth 8 } else { $null }

  return [regex]::Replace($tpl, '\{(\w+)\}', {
    param($m)
    $key = $m.Groups[1].Value
    if ($key -eq 'attributes') { return $(if ($attrText) { $attrText } else { "(none)" }) }
    if ($key -eq 'additional_verified_facts') { return $(if ($factBundleText) { $factBundleText } else { "(none)" }) }
    if ($key -eq 'content_plan') { return $(if ($planText) { $planText } else { "(none)" }) }
    if ($key -eq 'existing_features') { $key = 'features' }
    if ($key -eq 'existing_long_description') { $key = 'long_description' }
    $prop = $facts.PSObject.Properties[$key]
    if (-not $prop -or $null -eq $prop.Value) { return "(not provided)" }
    $v = $prop.Value
    if ($v -is [array]) { return "`n" + (($v | ForEach-Object { "  - $_" }) -join "`n") }
    return "$v"
  })
}

# 与 listing-api 的 callLLM() 同逻辑：strict json_schema，photo 可选。
function Call-LLM($system, $user, $cfg, $outputSchema, $imageUrl) {
  $userContent = $user
  if ($imageUrl) {
    $userContent = @(
      @{ type = "text"; text = $user },
      @{ type = "image_url"; image_url = @{ url = $imageUrl; detail = "low" } }
    )
  }
  $bodyMap = @{
    model    = $cfg.model
    messages = @(
      @{ role = "system"; content = $system },
      @{ role = "user";   content = $userContent }
    )
  }
  if ($cfg.response_format -eq 'json_schema') {
    $bodyMap['response_format'] = @{
      type = "json_schema"
      json_schema = @{
        name   = if ($cfg.schema_name) { $cfg.schema_name } else { "output" }
        strict = $true
        schema = $outputSchema
      }
    }
  } else {
    $bodyMap['response_format'] = @{ type = "json_object" }
  }
  if ($cfg.max_completion_tokens) { $bodyMap['max_completion_tokens'] = $cfg.max_completion_tokens }
  if ($null -ne $cfg.temperature)  { $bodyMap['temperature'] = $cfg.temperature }

  $body = $bodyMap | ConvertTo-Json -Depth 8 -Compress
  $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($body)
  $resp = Invoke-WebRequest -UseBasicParsing -Uri "https://api.openai.com/v1/chat/completions" -Method Post `
    -Headers @{ Authorization = "Bearer $apiKey" } `
    -ContentType "application/json" -Body $bodyBytes -TimeoutSec 180
  $respText = [System.Text.Encoding]::UTF8.GetString($resp.RawContentStream.ToArray())
  $parsedResp = $respText | ConvertFrom-Json
  Write-Host "  tokens: prompt=$($parsedResp.usage.prompt_tokens) completion=$($parsedResp.usage.completion_tokens)" -ForegroundColor DarkGray
  return $parsedResp.choices[0].message.content
}

function Extract-Json($raw) {
  $start = $raw.IndexOf('{')
  $end = $raw.LastIndexOf('}')
  if ($start -ge 0 -and $end -gt $start) {
    $candidate = $raw.Substring($start, $end - $start + 1)
    try { return $candidate | ConvertFrom-Json } catch { return $null }
  }
  return $null
}

# -------------------------------------------------------------
# 取待生成条目
# -------------------------------------------------------------
$r = Invoke-SbSql -SqlText "select wf2_next_items($(SqlStr $BatchId)::uuid, $Limit) as payload;" -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
$items = $r.data[0].payload
if (-not $items -or $items.Count -eq 0) { Write-Host "没有待生成条目" -ForegroundColor Yellow; exit 0 }

foreach ($item in $items) {
  Write-Host ""
  Write-Host "=== $($item.model_number) ===" -ForegroundColor Cyan
  Write-Host "  write_prompt: $($item.write_prompt.prompt_code) v$($item.write_prompt.version)"
  $writeNeedsPlan = $item.write_prompt.user_template -match '\{content_plan\}'

  # ---------------------------------------------------------
  # 两阶段路径：这个 scope 配了 SELECT prompt。
  # ---------------------------------------------------------
  if ($item.select_prompt) {
    Write-Host "  select_prompt: $($item.select_prompt.prompt_code) v$($item.select_prompt.version)" -ForegroundColor Magenta

    if (-not $item.select_has_required_facts) {
      Write-Host "  内容规划阶段缺少必需事实，跳过 LLM" -ForegroundColor Yellow
      Invoke-SbSql -SqlText "select wf2_write_result($(SqlStr $item.batch_item_id)::uuid, $(SqlStr 'SKIPPED: missing required facts for SELECT'), null);" -EnvMap $envMap | Out-Null
      continue
    }

    $selUserMsg = Render-Template $item.select_prompt.user_template $item.select_facts $item.select_attributes $null
    Write-Host "  --- 发给 SELECT 的 user message ---" -ForegroundColor DarkGray
    $selUserMsg -split "`n" | ForEach-Object { "    $_" }

    $selRaw = $null; $selParsed = $null
    try {
      $selRaw = Call-LLM $item.select_prompt.system_prompt $selUserMsg $item.select_prompt.model_config $item.select_prompt.output_schema $item.image_url
      $selParsed = Extract-Json $selRaw
    } catch {
      $selRaw = "Error: $($_.Exception.Message)"
    }

    Write-Host "  --- SELECT 返回（Content Plan） ---" -ForegroundColor DarkGray
    Write-Host $selRaw

    if ($null -eq $selParsed) {
      Write-Host "  SELECT 阶段 JSON 解析失败，WRITE 不会执行" -ForegroundColor Red
      $selCompact = $null
      Invoke-SbSql -SqlText @"
select wf2_write_result(
  $(SqlStr $item.batch_item_id)::uuid, $(SqlStr 'SKIPPED: SELECT stage failed to produce a valid content plan'), null,
  null, null, null,
  $(SqlStr $item.select_prompt.prompt_version_id)::uuid, $(SqlStr $selRaw), null, null, $(SqlStr $selUserMsg)
);
"@ -EnvMap $envMap | Out-Null
      continue
    }

    $selCompact = $selParsed | ConvertTo-Json -Depth 8 -Compress

    # 两阶段 WRITE：只喂 Content Plan，不喂原始 facts/attributes/photo。
    $writeUserMsg = Render-Template $item.write_prompt.user_template ([PSCustomObject]@{}) ([PSCustomObject]@{}) $selParsed
    Write-Host "  --- 发给 WRITE 的 user message ---" -ForegroundColor DarkGray
    $writeUserMsg -split "`n" | ForEach-Object { "    $_" }

    $raw = $null; $parsedJson = $null
    try {
      $raw = Call-LLM $item.write_prompt.system_prompt $writeUserMsg $item.write_prompt.model_config $item.write_prompt.output_schema $null
      $parsedJson = Extract-Json $raw
    } catch {
      $raw = "Error: $($_.Exception.Message)"
    }

    Write-Host "  --- WRITE 返回（最终文案） ---" -ForegroundColor DarkGray
    Write-Host $raw

    $parsedCompact = if ($parsedJson) { $parsedJson | ConvertTo-Json -Depth 8 -Compress } else { $null }
    $r2 = Invoke-SbSql -SqlText @"
select wf2_write_result(
  $(SqlStr $item.batch_item_id)::uuid, $(SqlStr $raw), $(if ($parsedCompact) { "$(SqlStr $parsedCompact)::jsonb" } else { "null" }),
  $(SqlStr $item.write_prompt.system_prompt), $(SqlStr $writeUserMsg), $(SqlStr $item.write_prompt.prompt_version_id)::uuid,
  $(SqlStr $item.select_prompt.prompt_version_id)::uuid, $(SqlStr $selRaw), $(SqlStr $selCompact)::jsonb, $(SqlStr $item.select_prompt.system_prompt), $(SqlStr $selUserMsg)
) as written;
"@ -EnvMap $envMap
    if ($r2.ok) { Write-Host "  写入 $($r2.data[0].written) 个字段值" -ForegroundColor Green }
    else { Write-Host "  写入失败：$($r2.error)" -ForegroundColor Red }
    continue
  }

  # ---------------------------------------------------------
  # 没有 SELECT prompt：WRITE 若引用了 {content_plan} 就是配置不完整。
  # ---------------------------------------------------------
  if ($writeNeedsPlan) {
    Write-Host "  write_prompt 需要 {content_plan}，但这个 scope 没配 SELECT prompt——判定为配置不完整" -ForegroundColor Red
    Invoke-SbSql -SqlText "select wf2_write_result($(SqlStr $item.batch_item_id)::uuid, $(SqlStr 'SKIPPED: write_prompt requires {content_plan} but no SELECT prompt is configured'), null, null, null, $(SqlStr $item.write_prompt.prompt_version_id)::uuid);" -EnvMap $envMap | Out-Null
    continue
  }

  # ---------------------------------------------------------
  # legacy 单阶段路径：跟这次改动之前完全一样。
  # ---------------------------------------------------------
  if (-not $item.has_required_facts) {
    Write-Host "  缺少必需事实，跳过 LLM" -ForegroundColor Yellow
    Invoke-SbSql -SqlText "select wf2_write_result($(SqlStr $item.batch_item_id)::uuid, $(SqlStr 'SKIPPED: missing required facts'), null);" -EnvMap $envMap | Out-Null
    continue
  }

  $userMsg = Render-Template $item.write_prompt.user_template $item.facts $item.attributes $null
  Write-Host "  --- 发给模型的 user message ---" -ForegroundColor DarkGray
  $userMsg -split "`n" | ForEach-Object { "    $_" }

  $raw = $null; $parsedJson = $null
  try {
    $raw = Call-LLM $item.write_prompt.system_prompt $userMsg $item.write_prompt.model_config $item.write_prompt.output_schema $item.image_url
    $parsedJson = Extract-Json $raw
  } catch {
    Write-Host "  LLM 调用失败：$($_.Exception.Message)" -ForegroundColor Red
    continue
  }

  Write-Host "  --- 模型返回 ---" -ForegroundColor DarkGray
  Write-Host $raw

  if ($null -eq $parsedJson) {
    Write-Host "  JSON 解析失败" -ForegroundColor Red
    Invoke-SbSql -SqlText "select wf2_write_result($(SqlStr $item.batch_item_id)::uuid, $(SqlStr $raw), null, null, null, $(SqlStr $item.write_prompt.prompt_version_id)::uuid);" -EnvMap $envMap | Out-Null
    continue
  }

  $parsedCompact = $parsedJson | ConvertTo-Json -Depth 8 -Compress
  $r2 = Invoke-SbSql -SqlText "select wf2_write_result($(SqlStr $item.batch_item_id)::uuid, $(SqlStr $raw), $(SqlStr $parsedCompact)::jsonb, null, null, $(SqlStr $item.write_prompt.prompt_version_id)::uuid) as written;" -EnvMap $envMap
  if ($r2.ok) {
    Write-Host "  写入 $($r2.data[0].written) 个字段值" -ForegroundColor Green
  } else {
    Write-Host "  写入失败：$($r2.error)" -ForegroundColor Red
  }
}

# -------------------------------------------------------------
# 验收：字段值落库情况
# -------------------------------------------------------------
Write-Host ""
Write-Host "=== 验收：batch_field_values ===" -ForegroundColor Cyan
$sql = @"
select bi.model_number, mf.display_name, mf.column_index,
       left(bfv.export_text, 70) as value_preview,
       pv.prompt_code, pv.version
from batch_field_values bfv
join batch_items bi on bi.id = bfv.batch_item_id
join marketplace_fields mf on mf.id = bfv.marketplace_field_id
left join prompt_versions pv on pv.id = bfv.prompt_version_id
where bi.batch_id = $(SqlStr $BatchId)::uuid
order by bi.model_number, mf.column_index;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if ($r.ok) {
  $r.data | ForEach-Object {
    "  [$($_.model_number)] c$($_.column_index) $($_.display_name)".PadRight(48) + " = $($_.value_preview)"
  }
} else { Write-Host $r.error -ForegroundColor Red }
