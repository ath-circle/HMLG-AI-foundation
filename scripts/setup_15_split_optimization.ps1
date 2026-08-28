# =============================================================
# setup_15_split_optimization.ps1
# 把当前 ACTIVE 版本里混在一起的 system_prompt 拆回两块，发布为新版本。
# 拆分点：optimization 段落以 "SEO:" 开头（v6 拼装时的固定顺序）。
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

$r = Invoke-SbSql -SqlText "select version, system_prompt, user_template, output_schema, model_config, input_schema from prompt_versions where prompt_code='WFAIR_ACCENT_CHAIR_LISTING' and status='ACTIVE';" -EnvMap $envMap
if (-not $r.ok) { Write-Host $r.error -ForegroundColor Red; exit 1 }
$cur = $r.data[0]
Write-Host "当前 ACTIVE = v$($cur.version)" -ForegroundColor Cyan

$full = $cur.system_prompt
$idx = $full.IndexOf("SEO:")
if ($idx -lt 0) {
  Write-Host "找不到 'SEO:' 分界，无法自动拆分" -ForegroundColor Red
  exit 1
}
$instruction = $full.Substring(0, $idx).TrimEnd()
$optimization = $full.Substring($idx).Trim()

Write-Host "  核心指令      : $($instruction.Length) 字符"
Write-Host "  优化偏好      : $($optimization.Length) 字符"

$outSchema = ($cur.output_schema | ConvertTo-Json -Compress -Depth 8)
$modelCfg  = ($cur.model_config  | ConvertTo-Json -Compress -Depth 5)

$sql = @"
select prompt_publish(
  'WFAIR_ACCENT_CHAIR_LISTING','WFAIR','UPH_ACCENT_CHAIR',
  $(SqlStr $instruction),
  $(SqlStr $optimization),
  $(SqlStr $cur.user_template),
  array['features','long_description']::text[],
  '{}'::text[],
  array['features','long_description']::text[],
  $(SqlStr $outSchema)::jsonb,
  $(SqlStr $modelCfg)::jsonb,
  'v8: Optimization Preferences 拆回独立字段，拼装改为使用时进行'
) as r;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host ""
Write-Host "发布 v$($r.data[0].r.version)，$($r.data[0].r.rules_repointed) 条规则改指向" -ForegroundColor Green

Write-Host ""
Write-Host "=== 验证：库里是分开存的，发给模型的是拼好的 ===" -ForegroundColor Cyan
$r2 = Invoke-SbSql -SqlText "select length(system_prompt) as sys_len, length(optimization_preferences) as opt_len from prompt_versions where prompt_code='WFAIR_ACCENT_CHAIR_LISTING' and status='ACTIVE';" -EnvMap $envMap
Write-Host "  库中 system_prompt            : $($r2.data[0].sys_len) 字符"
Write-Host "  库中 optimization_preferences : $($r2.data[0].opt_len) 字符"

$code = "VERIFY-" + (Get-Date -Format "HHmmss")
$r3 = Invoke-SbSql -SqlText "select wf2_prepare_batch($(SqlStr $code),'WFAIR',array['1003DGY-1']::text[]) as id;" -EnvMap $envMap
$bid = $r3.data[0].id
$r4 = Invoke-SbSql -SqlText "select wf2_next_items($(SqlStr $bid)::uuid,1) as p;" -EnvMap $envMap
$assembled = $r4.data[0].p[0].prompt.system_prompt
Write-Host "  wf2_next_items 返回的拼装结果 : $($assembled.Length) 字符"
Write-Host "  含核心指令: $(if ($assembled -match 'e-commerce copywriter') {'是'} else {'否'})   含优化偏好: $(if ($assembled -match 'AEO') {'是'} else {'否'})" -ForegroundColor Green

$sql = @"
delete from batch_items where batch_id=$(SqlStr $bid)::uuid;
delete from batches where id=$(SqlStr $bid)::uuid;
delete from source_records where source_file_id in (select id from source_files where file_hash=$(SqlStr $code));
delete from source_files where file_hash=$(SqlStr $code);
"@
Invoke-SbSql -SqlText $sql -EnvMap $envMap | Out-Null
