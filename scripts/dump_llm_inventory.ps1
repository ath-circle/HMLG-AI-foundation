# =============================================================
# dump_llm_inventory.ps1
# 完整清点「一次 LLM 调用里，每一段内容分别从哪来」。
# 分三个来源：批次 / Supabase 产品数据 / Supabase prompt 配置。（Airtable 已不用，2026-11-24）
# =============================================================
param([string]$Model = "1003DGY-1")

. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

$code = "INV-" + (Get-Date -Format "HHmmss")
$r = Invoke-SbSql -SqlText "select wf2_prepare_batch($(SqlStr $code),'WFAIR',array[$(SqlStr $Model)]::text[]) as id;" -EnvMap $envMap
$bid = $r.data[0].id
$item = (Invoke-SbSql -SqlText "select wf2_next_items($(SqlStr $bid)::uuid,1) as p;" -EnvMap $envMap).data[0].p[0]
$cur  = (Invoke-SbSql -SqlText "select prompt_current('WFAIR_ACCENT_CHAIR_LISTING') as c;" -EnvMap $envMap).data[0].c[0]

$line = "-" * 76

Write-Host ""
Write-Host "  一次 LLM 调用的完整构成" -ForegroundColor White
Write-Host "  prompt: $($item.prompt.prompt_code) v$($item.prompt.version)   模型: $($item.prompt.model_config.provider)/$($item.prompt.model_config.model)"
Write-Host $line -ForegroundColor DarkGray

Write-Host ""
Write-Host "[A] 批次提供 —— 不进入 prompt 正文，只决定「做哪些、用哪套」" -ForegroundColor Yellow
Write-Host "    Batches.Model Numbers Input   -> 要生成哪些型号"
Write-Host "    Batches.Marketplace           -> 选中哪套 prompt / 模板 / 映射规则"
Write-Host "    (产品数据来自 Supabase 的产品表)" -ForegroundColor DarkGray

Write-Host ""
Write-Host "[B] SUPABASE prompt_versions 提供 —— prompt 本身" -ForegroundColor Yellow
$sysLen = ($cur.system_prompt).Length
$optLen = if ($cur.optimization_preferences) { ($cur.optimization_preferences).Length } else { 0 }
Write-Host "    system_prompt              $sysLen 字符   核心指令（角色/任务/硬规则）"
Write-Host "    optimization_preferences   $optLen 字符    SEO / AEO / 转化策略"
Write-Host "                               ^ 这两块使用时拼成 system message，库里分开存"
Write-Host "    user_template              卡槽布局（下面 [C] 填进去）"
Write-Host "    output_schema              严格契约，OpenAI 侧强制校验返回结构"
Write-Host "    model_config               $($item.prompt.model_config.model) / $($item.prompt.model_config.response_format)"

Write-Host ""
Write-Host "[C] SUPABASE 产品数据 提供 —— 填进卡槽的事实" -ForegroundColor Yellow
$slots = $cur.input_schema.fact_whitelist
Write-Host "    生效卡槽（$($slots.Count) 个）："
foreach ($s in $slots) {
  $v = $item.facts.PSObject.Properties[$s]
  $preview = if ($v -and $v.Value) {
    if ($v.Value -is [array]) { "$($v.Value.Count) 条" } else { "$([Math]::Min(48, "$($v.Value)".Length)) 字符起…" }
  } else { "(空)" }
  Write-Host "      {$s}".PadRight(26) + " <- product_info_master.$s".PadRight(38) + " [$preview]"
}
$attrs = $cur.input_schema.attribute_whitelist
if ($attrs -and $attrs.Count -gt 0) {
  Write-Host "    {attributes} <- product_attributes (EAV)，白名单 $($attrs.Count) 项"
} else {
  Write-Host "    {attributes}".PadRight(26) + " 未启用（模板里没用这个卡槽）" -ForegroundColor DarkGray
}

Write-Host ""
Write-Host "    结构上到不了模型的（不在白名单）：" -ForegroundColor DarkGray
Write-Host "      additional_product_info.pi_extra   内部制造数据，含已知错误值" -ForegroundColor DarkGray
Write-Host "      internal_only_info                 内部专用，视图层就已排除" -ForegroundColor DarkGray

Write-Host ""
Write-Host "[D] 模型返回 -> 拆进 Wayfair 模板字段" -ForegroundColor Yellow
foreach ($rule in ($item.rules | Sort-Object target_field_instance)) {
  Write-Host "    $($rule.output_path)".PadRight(30) + " -> $($rule.display_name)"
}

Write-Host ""
Write-Host $line -ForegroundColor DarkGray

$sql = @"
delete from batch_items where batch_id=$(SqlStr $bid)::uuid;
delete from batches where id=$(SqlStr $bid)::uuid;
delete from source_records where source_file_id in (select id from source_files where file_hash=$(SqlStr $code));
delete from source_files where file_hash=$(SqlStr $code);
"@
Invoke-SbSql -SqlText $sql -EnvMap $envMap | Out-Null
