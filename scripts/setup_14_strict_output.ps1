# =============================================================
# setup_14_strict_output.ps1
# 从 json_object 模式切到 OpenAI Structured Outputs 严格模式。
#
# 起因：v3/v4 实测暴露了三类「不报错但结果坏」的问题
#   1. romance_copy 有时返回数组而不是字符串（类型漂移）
#   2. feature_bullets 键出现两次（重复键，解析时静默取其一）
#   3. bullets 条数不受控
# json_object 只保证「是合法 JSON」，管不了这些。
# 严格模式由 OpenAI 侧按 schema 校验生成，三个问题一次根治。
#
# 已实测确认：strict 模式接受 minItems/maxItems。
#
# output_schema 因此必须是 strict 兼容的：
#   顶层 type=object、additionalProperties=false、所有键都在 required 里。
# 这也让 output_schema 从「文档」变成了真正被执行的契约。
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

$r = Invoke-SbSql -SqlText "select id, version, model_config from prompt_versions where status='ACTIVE';" -EnvMap $envMap
if (-not $r.ok -or $r.data.Count -eq 0) { Write-Host "没有 ACTIVE 版本" -ForegroundColor Red; exit 1 }
$cur = $r.data[0]
$newVersion = [int]$cur.version + 1
Write-Host "当前 ACTIVE = v$($cur.version)，将建 v$newVersion" -ForegroundColor Cyan

$outputSchema = @{
  type                 = "object"
  additionalProperties = $false
  required             = @("product_name","romance_copy","feature_bullets")
  properties           = @{
    product_name    = @{ type = "string"; description = "55-80 chars: [Collection] [Color] [Material] [Feature] [Category noun]" }
    romance_copy    = @{ type = "string"; description = "2-3 paragraphs separated by blank lines inside one string" }
    feature_bullets = @{
      type     = "array"
      minItems = 3
      maxItems = 5
      items    = @{ type = "string" }
    }
  }
} | ConvertTo-Json -Compress -Depth 8

$modelConfig = @{
  provider              = "openai"
  model                 = $cur.model_config.model
  max_completion_tokens = 2000
  response_format       = "json_schema"
  schema_name           = "listing_content"
} | ConvertTo-Json -Compress

$sql = @"
insert into prompt_versions
  (prompt_code, version, task_code, marketplace_id, marketplace_category_id,
   system_prompt, user_template, input_schema, output_schema, model_config, status, notes)
select prompt_code, $newVersion, task_code, marketplace_id, marketplace_category_id,
       system_prompt, user_template, input_schema,
       $(SqlStr $outputSchema)::jsonb, $(SqlStr $modelConfig)::jsonb, 'DRAFT',
       'v${newVersion}: 改用 Structured Outputs 严格模式，根治类型漂移/重复键/条数失控'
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
$r4 = Invoke-SbSql -SqlText "select pv.version, pv.status, pv.model_config->>'model' as model, pv.model_config->>'response_format' as fmt, count(mr.id) as rules from prompt_versions pv left join mapping_rules mr on mr.prompt_version_id=pv.id and mr.active group by pv.id, pv.version, pv.status, pv.model_config order by pv.version;" -EnvMap $envMap
if ($r4.ok) { $r4.data | ForEach-Object { "  v$($_.version) [$($_.status)]".PadRight(20) + " $($_.model)".PadRight(16) + " $($_.fmt)".PadRight(14) + " 规则=$($_.rules)" } }
