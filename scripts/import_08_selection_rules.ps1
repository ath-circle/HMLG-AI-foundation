# =============================================================
# import_08_selection_rules.ps1
# 把选品指南（Selection Guide）的 47 条真实规则灌进 selection_rules
# 目标平台：Wayfair（首要开发目标）
# =============================================================
. "$PSScriptRoot\lib_xlsx.ps1"
. "$PSScriptRoot\lib_supabase.ps1"

$envMap = Get-SbEnv
$filePath = "$PSScriptRoot\..\Partial Raferance\6-Selection Guide - Ecommerce Optimized Item_Rusty_20260414.xlsx"

Write-Host "=== 读取 Selection Guide ===" -ForegroundColor Cyan
$rows = Read-XlsxSheet -Path $filePath -SheetName "Sheet1"
Write-Host "总行数：$($rows.Count)"

$modeMap = @{ "Add All" = "ADD_ALL"; "Qualified Only" = "QUALIFIED_ONLY"; "No" = "DO_NOT_ADD" }

$sql = @"
select id from marketplaces where marketplace_code = 'WFAIR';
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok -or $r.data.Count -eq 0) { Write-Host "找不到 WFAIR" -ForegroundColor Red; exit 1 }
$wfairId = $r.data[0].id

function JsonOrNull($obj) {
  if (-not $obj) { return "null" }
  $j = ($obj | ConvertTo-Json -Compress)
  return "$(SqlStr $j)::jsonb"
}

$ruleRows = New-Object System.Collections.Generic.List[string]
$seq = 0
for ($i = 1; $i -le $rows.Count - 1; $i++) {
  $row = $rows[$i]
  if ($row.Count -eq 0) { continue }
  $category = "$($row[1])".Trim()
  $itemType = "$($row[2])".Trim()
  $selection = "$($row[3])".Trim()
  $sizeQ = "$($row[4])".Trim()
  $pkgQ = "$($row[5])".Trim()
  $otherQ = "$($row[6])".Trim()
  if (-not $category -or $category -eq "Category" -or -not $modeMap.ContainsKey($selection)) { continue }
  $seq++

  $sizeCond  = if ($sizeQ  -and $sizeQ  -ne "-") { JsonOrNull(@{ raw = $sizeQ }) } else { "null" }
  $pkgCond   = if ($pkgQ   -and $pkgQ   -ne "-") { JsonOrNull(@{ raw = $pkgQ }) }  else { "null" }
  $otherCond = if ($otherQ -and $otherQ -ne "-") { JsonOrNull(@{ raw = $otherQ }) } else { "null" }
  $depCond   = if ($otherQ -match "Follow") { JsonOrNull(@{ follow_hint = $otherQ }) } else { "null" }

  $ruleId = "RULE-{0:D3}" -f $seq
  $ruleRows.Add(@"
($(SqlStr $wfairId)::uuid, 'HOMELEGANCE_SELECTION_GUIDE', 1, $(SqlStr $ruleId), $seq,
 $(SqlStr $category), $(SqlStr $itemType), $(SqlStr $modeMap[$selection]),
 $sizeCond, $pkgCond, $otherCond, $depCond)
"@.Trim())
}
Write-Host "解析出 $($ruleRows.Count) 条规则"

$sql = @"
insert into selection_rules
  (marketplace_id, rule_set_code, rule_set_version, rule_ref, priority,
   internal_category, internal_item_type, selection_mode,
   size_condition, package_condition, other_condition, dependency_rule, status)
select v.marketplace_id, v.rule_set_code, v.rule_set_version, v.rule_ref, v.priority,
       v.internal_category, v.internal_item_type, v.selection_mode,
       v.size_condition, v.package_condition, v.other_condition, v.dependency_rule, 'ACTIVE'
from (values $($ruleRows -join ",`n")) as v(marketplace_id, rule_set_code, rule_set_version, rule_ref, priority,
  internal_category, internal_item_type, selection_mode, size_condition, package_condition, other_condition, dependency_rule);
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "写入完成（$($ruleRows.Count) 条）" -ForegroundColor Green
