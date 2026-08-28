# =============================================================
# setup_12_switch_to_openai.ps1
# 把生成用的模型从 Anthropic 换成 OpenAI。
#
# 为什么要开 v3 而不是改 v2：
#   prompt_versions 有 guard_active_config，ACTIVE 行除 status 外不可改。
#   换模型确实值得记一个版本——同一套 prompt 在不同模型上的产出特征不同，
#   将来对比效果时需要知道某批内容到底是哪个模型写的。
#
# prompt 正文（system_prompt / user_template / input_schema / output_schema）
# 从 v2 原样继承，不重复维护一份，只替换 model_config。
# =============================================================
param(
  [string]$Model = "gpt-5.4-mini",
  [string]$Provider = "openai"
)

. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

Write-Host "=== 当前激活版本 ===" -ForegroundColor Cyan
$r = Invoke-SbSql -SqlText "select id, prompt_code, version, status, model_config from prompt_versions order by version;" -EnvMap $envMap
if (-not $r.ok) { Write-Host $r.error -ForegroundColor Red; exit 1 }
$r.data | ForEach-Object { "  v$($_.version) $($_.prompt_code) [$($_.status)]  model=$($_.model_config.model)" }

$activeRow = $r.data | Where-Object { $_.status -eq 'ACTIVE' } | Select-Object -First 1
if (-not $activeRow) { Write-Host "没有 ACTIVE 版本" -ForegroundColor Red; exit 1 }

# 已经是目标 provider 就不用再开版本
if ($activeRow.model_config.provider -eq $Provider -and $activeRow.model_config.model -eq $Model) {
  Write-Host ""
  Write-Host "当前激活版本已经是 $Provider / $Model，无需变更" -ForegroundColor Yellow
  exit 0
}

$newVersion = ([int]($r.data | Measure-Object -Property version -Maximum).Maximum) + 1
Write-Host ""
Write-Host "=== 建 v$newVersion（$Provider / $Model） ===" -ForegroundColor Cyan

$modelConfig = @{
  provider              = $Provider
  model                 = $Model
  max_completion_tokens = 2000
  response_format       = "json_object"
} | ConvertTo-Json -Compress

# 正文整段从当前 ACTIVE 版本复制
$sql = @"
insert into prompt_versions
  (prompt_code, version, task_code, marketplace_id, marketplace_category_id,
   system_prompt, user_template, input_schema, output_schema, model_config, status, notes)
select prompt_code, $newVersion, task_code, marketplace_id, marketplace_category_id,
       system_prompt, user_template, input_schema, output_schema,
       $(SqlStr $modelConfig)::jsonb, 'DRAFT',
       'v${newVersion}: 正文继承自 v$($activeRow.version)，仅切换模型为 $Provider/$Model'
from prompt_versions where id = $(SqlStr $activeRow.id)::uuid
returning id;
"@
$r2 = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r2.ok) { Write-Host "失败：$($r2.error)" -ForegroundColor Red; exit 1 }
$newId = $r2.data[0].id
Write-Host "  v$newVersion = $newId" -ForegroundColor Green

Write-Host ""
Write-Host "=== 切换激活 + 规则改指向 ===" -ForegroundColor Cyan
$sql = @"
update prompt_versions set status='RETIRED', retired_at=now()
  where id=$(SqlStr $activeRow.id)::uuid and status='ACTIVE';
update prompt_versions set status='ACTIVE', activated_at=now()
  where id=$(SqlStr $newId)::uuid and status<>'ACTIVE';
update mapping_rules set prompt_version_id=$(SqlStr $newId)::uuid, updated_at=now()
  where source_type='GENERATED' and active;
"@
$r3 = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r3.ok) { Write-Host "失败：$($r3.error)" -ForegroundColor Red; exit 1 }
Write-Host "  完成" -ForegroundColor Green

Write-Host ""
Write-Host "=== 验收 ===" -ForegroundColor Cyan
$sql = @"
select pv.version, pv.status, pv.model_config->>'provider' as provider,
       pv.model_config->>'model' as model, count(mr.id) as rules_pointing
from prompt_versions pv
left join mapping_rules mr on mr.prompt_version_id = pv.id and mr.active
group by pv.id, pv.version, pv.status, pv.model_config
order by pv.version;
"@
$r4 = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if ($r4.ok) {
  $r4.data | ForEach-Object {
    "  v$($_.version) [$($_.status)]".PadRight(20) + " $($_.provider)/$($_.model)".PadRight(28) + " 指向它的规则=$($_.rules_pointing)"
  }
} else { Write-Host $r4.error -ForegroundColor Red }
