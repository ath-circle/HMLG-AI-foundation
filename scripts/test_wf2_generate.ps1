# =============================================================
# test_wf2_generate.ps1
# 端到端验证：wf2_next_items -> 真实 LLM 调用 -> wf2_write_result
# 用 PowerShell 跑通，证明 SQL 层正确，Edge Function 只是同样逻辑的搬运。
#
# 需要 .env 里有 ANTHROPIC_API_KEY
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
  Write-Host "  prompt: $($item.prompt.prompt_code) v$($item.prompt.version)"

  if (-not $item.has_required_facts) {
    Write-Host "  缺少必需事实，跳过 LLM" -ForegroundColor Yellow
    Invoke-SbSql -SqlText "select wf2_write_result($(SqlStr $item.batch_item_id)::uuid, $(SqlStr 'SKIPPED: missing required facts'), null);" -EnvMap $envMap | Out-Null
    continue
  }

  # 渲染 user_template（与 Edge Function 里 renderTemplate 同逻辑）
  $attrParts = @()
  foreach ($p in $item.attributes.PSObject.Properties) {
    $a = $p.Value
    $unit = if ($a.u) { " $($a.u)" } else { "" }
    $val = if ($a.v) { $a.v } else { $a.n }
    $attrParts += "$($p.Name): $val$unit"
  }
  $attrText = $attrParts -join "; "

  $factParts = @()
  foreach ($p in $item.facts.PSObject.Properties) {
    if ($p.Name -eq 'features' -or $p.Name -eq 'long_description') { continue }
    if ($null -eq $p.Value) { continue }
    $v = if ($p.Value -is [array]) { $p.Value -join '; ' } else { $p.Value }
    $factParts += "$($p.Name): $v"
  }
  $factBundleText = $factParts -join "; "

  $userMsg = $item.prompt.user_template
  $userMsg = [regex]::Replace($userMsg, '\{(\w+)\}', {
    param($m)
    $key = $m.Groups[1].Value
    if ($key -eq 'attributes') { return $attrText }
    if ($key -eq 'additional_verified_facts') { return $factBundleText }
    if ($key -eq 'existing_features') { $key = 'features' }
    if ($key -eq 'existing_long_description') { $key = 'long_description' }
    $prop = $item.facts.PSObject.Properties[$key]
    if (-not $prop -or $null -eq $prop.Value) { return "(not provided)" }
    $v = $prop.Value
    if ($v -is [array]) { return "`n" + (($v | ForEach-Object { "  - $_" }) -join "`n") }
    return "$v"
  })

  Write-Host "  --- 发给模型的 user message ---" -ForegroundColor DarkGray
  $userMsg -split "`n" | ForEach-Object { "    $_" }

  # 调 OpenAI Chat Completions。
  # response_format=json_object 保证返回是合法 JSON，
  # 把「解析失败重试」这条路径的触发概率降到接近零（但代码里仍保留兜底）。
  $cfg = $item.prompt.model_config
  $bodyMap = @{
    model    = $cfg.model
    messages = @(
      @{ role = "system"; content = $item.prompt.system_prompt },
      @{ role = "user";   content = $userMsg }
    )
  }
  # json_schema 严格模式：由 OpenAI 侧按 output_schema 校验生成，
  # 类型漂移/重复键/条数失控在源头就不可能发生。
  # json_object 是退路（只保证是合法 JSON）。
  if ($cfg.response_format -eq 'json_schema') {
    $bodyMap['response_format'] = @{
      type = "json_schema"
      json_schema = @{
        name   = if ($cfg.schema_name) { $cfg.schema_name } else { "output" }
        strict = $true
        schema = $item.prompt.output_schema
      }
    }
  } else {
    $bodyMap['response_format'] = @{ type = "json_object" }
  }
  if ($cfg.max_completion_tokens) { $bodyMap['max_completion_tokens'] = $cfg.max_completion_tokens }
  if ($null -ne $cfg.temperature)  { $bodyMap['temperature'] = $cfg.temperature }

  $body = $bodyMap | ConvertTo-Json -Depth 8 -Compress
  $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($body)
  $raw = ""
  try {
    $resp = Invoke-WebRequest -UseBasicParsing -Uri "https://api.openai.com/v1/chat/completions" -Method Post `
      -Headers @{ Authorization = "Bearer $apiKey" } `
      -ContentType "application/json" -Body $bodyBytes -TimeoutSec 180
    $respText = [System.Text.Encoding]::UTF8.GetString($resp.RawContentStream.ToArray())
    $parsedResp = $respText | ConvertFrom-Json
    $raw = $parsedResp.choices[0].message.content
    Write-Host "  tokens: prompt=$($parsedResp.usage.prompt_tokens) completion=$($parsedResp.usage.completion_tokens)" -ForegroundColor DarkGray
  } catch {
    Write-Host "  LLM 调用失败：$($_.Exception.Message)" -ForegroundColor Red
    if ($_.Exception.Response) {
      $s = $_.Exception.Response.GetResponseStream()
      if ($s.CanSeek) { $s.Position = 0 }
      Write-Host "  $((New-Object System.IO.StreamReader($s)).ReadToEnd())" -ForegroundColor Red
    }
    continue
  }

  Write-Host "  --- 模型返回 ---" -ForegroundColor DarkGray
  Write-Host $raw

  # 抽 JSON
  $start = $raw.IndexOf('{')
  $end = $raw.LastIndexOf('}')
  $parsedJson = $null
  if ($start -ge 0 -and $end -gt $start) {
    $candidate = $raw.Substring($start, $end - $start + 1)
    try { $parsedJson = $candidate | ConvertFrom-Json } catch {}
  }

  if ($null -eq $parsedJson) {
    Write-Host "  JSON 解析失败" -ForegroundColor Red
    Invoke-SbSql -SqlText "select wf2_write_result($(SqlStr $item.batch_item_id)::uuid, $(SqlStr $raw), null, null, null, $(SqlStr $item.prompt.prompt_version_id)::uuid);" -EnvMap $envMap | Out-Null
    continue
  }

  $parsedCompact = $parsedJson | ConvertTo-Json -Depth 8 -Compress
  $r2 = Invoke-SbSql -SqlText "select wf2_write_result($(SqlStr $item.batch_item_id)::uuid, $(SqlStr $raw), $(SqlStr $parsedCompact)::jsonb, null, null, $(SqlStr $item.prompt.prompt_version_id)::uuid) as written;" -EnvMap $envMap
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
