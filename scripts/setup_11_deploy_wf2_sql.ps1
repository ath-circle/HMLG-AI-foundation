# 部署 sql/12_workflow2.sql 到线上
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

$sqlPath = "$PSScriptRoot\..\sql\12_workflow2.sql"
$sqlText = [System.IO.File]::ReadAllText($sqlPath, [System.Text.Encoding]::UTF8)

Write-Host "=== 部署 12_workflow2.sql ($($sqlText.Length) chars) ===" -ForegroundColor Cyan
$r = Invoke-SbSql -SqlText $sqlText -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "部署成功" -ForegroundColor Green

Write-Host ""
Write-Host "=== 验收：函数是否就位 ===" -ForegroundColor Cyan
$r2 = Invoke-SbSql -SqlText "select p.proname, pg_get_function_arguments(p.oid) as args from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'wf2%' order by p.proname;" -EnvMap $envMap
if ($r2.ok) { $r2.data | ForEach-Object { "  $($_.proname)($($_.args))" } } else { Write-Host $r2.error -ForegroundColor Red }
