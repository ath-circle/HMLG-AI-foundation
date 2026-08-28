# =============================================================
# dump_prompt.ps1
# 把「实际发给 LLM 的东西」原样打印出来：
#   system prompt + 渲染后的 user message + response_format
# 不调用模型，只做渲染，方便审阅 prompt 内容。
# =============================================================
param([string]$Model = "1003DGY-1")

. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

# 建一个临时批次拿到完整上下文，看完即删
$code = "DUMP-" + (Get-Date -Format "yyyyMMddHHmmss")
$r = Invoke-SbSql -SqlText "select wf2_prepare_batch($(SqlStr $code), 'WFAIR', array[$(SqlStr $Model)]::text[]) as id;" -EnvMap $envMap
if (-not $r.ok) { Write-Host $r.error -ForegroundColor Red; exit 1 }
$batchId = $r.data[0].id

$r = Invoke-SbSql -SqlText "select wf2_next_items($(SqlStr $batchId)::uuid, 1) as p;" -EnvMap $envMap
$item = $r.data[0].p[0]

if (-not $item) {
  Write-Host "型号 $Model 没有可生成上下文（可能不在 product_info_master 里）" -ForegroundColor Yellow
} else {

  Write-Host ("=" * 78) -ForegroundColor DarkGray
  Write-Host " PROMPT: $($item.prompt.prompt_code) v$($item.prompt.version)" -ForegroundColor Cyan
  Write-Host " MODEL : $($item.prompt.model_config.provider)/$($item.prompt.model_config.model)  ($($item.prompt.model_config.response_format))" -ForegroundColor Cyan
  Write-Host " 产品  : $($item.model_number)" -ForegroundColor Cyan
  Write-Host ("=" * 78) -ForegroundColor DarkGray

  Write-Host ""
  Write-Host "########## SYSTEM MESSAGE ##########" -ForegroundColor Yellow
  Write-Host $item.prompt.system_prompt

  # 渲染 user message
  $attrParts = @()
  foreach ($p in $item.attributes.PSObject.Properties) {
    $a = $p.Value
    $unit = if ($a.u) { " $($a.u)" } else { "" }
    $val = if ($a.v) { $a.v } else { $a.n }
    $attrParts += "$($p.Name): $val$unit"
  }
  $attrText = $attrParts -join "; "

  $userMsg = [regex]::Replace($item.prompt.user_template, '\{(\w+)\}', {
    param($m)
    $key = $m.Groups[1].Value
    if ($key -eq 'attributes') { return $attrText }
    $prop = $item.facts.PSObject.Properties[$key]
    if (-not $prop -or $null -eq $prop.Value) { return "(not provided)" }
    $v = $prop.Value
    if ($v -is [array]) { return "`n" + (($v | ForEach-Object { "  - $_" }) -join "`n") }
    return "$v"
  })

  Write-Host ""
  Write-Host "########## USER MESSAGE ##########" -ForegroundColor Yellow
  Write-Host $userMsg

  Write-Host ""
  Write-Host "########## RESPONSE FORMAT (强制契约) ##########" -ForegroundColor Yellow
  Write-Host ($item.prompt.output_schema | ConvertTo-Json -Depth 8)

  Write-Host ""
  Write-Host "########## 事实来源 ##########" -ForegroundColor Yellow
  Write-Host "白名单放行的事实字段 ($(($item.facts.PSObject.Properties | Measure-Object).Count) 个)：" -ForegroundColor DarkGray
  $item.facts.PSObject.Properties | ForEach-Object { "  $($_.Name)" }
  Write-Host "白名单放行的量测属性 ($(($item.attributes.PSObject.Properties | Measure-Object).Count) 个)：" -ForegroundColor DarkGray
  $item.attributes.PSObject.Properties | ForEach-Object { "  $($_.Name)" }
}

# 清理
$sql = @"
delete from batch_items where batch_id = $(SqlStr $batchId)::uuid;
delete from batches where id = $(SqlStr $batchId)::uuid;
delete from source_records where source_file_id in (select id from source_files where file_hash = $(SqlStr $code));
delete from source_files where file_hash = $(SqlStr $code);
"@
Invoke-SbSql -SqlText $sql -EnvMap $envMap | Out-Null
