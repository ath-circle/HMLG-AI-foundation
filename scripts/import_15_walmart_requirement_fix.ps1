# =============================================================
# import_15_walmart_requirement_fix.ps1
# Walmart 必填级别回填（修正版）
#
# 隐藏 sheet 用的是全路径字段码，主表用的是叶子名：
#   productIdentifiers_productId                                  -> productId
#   additionalProductIdentifier_additionalProductIdentifierType   -> additionalProductIdentifierType
#   shippingDimensions_ShippingDimensionsDepth                    -> ShippingDimensionsDepth
# 所以匹配规则是：先按全码精确匹配，再按最后一段（不分大小写）匹配。
# =============================================================
. "$PSScriptRoot\lib_xlsx.ps1"
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv
$root = "C:\Users\user\Desktop\Yuan\taxonomy spec ai listing\Marketplace posting Templates"

$wmId = (Invoke-SbSql -SqlText "select id from marketplaces where marketplace_code='WMDV';" -EnvMap $envMap).data[0].id
$tvs = (Invoke-SbSql -SqlText "select id, file_name, template_code from template_versions where marketplace_id='$wmId';" -EnvMap $envMap).data

foreach ($tv in $tvs) {
  $path = Join-Path $root "Walmart\$($tv.file_name)"
  if (-not (Test-Path $path)) { continue }
  $h = Read-XlsxSheet -Path $path -SheetName "Hidden_product_content_and_sit"
  if ($h.Count -lt 3) { continue }
  $mx = 0; foreach ($k in $h[0].Keys) { if ($k -gt $mx) { $mx = $k } }

  $rows = New-Object System.Collections.Generic.List[string]
  for ($c = 2; $c -le $mx; $c++) {
    $key = "$($h[0][$c])".Trim()
    $lvl = "$($h[2][$c])".Trim()
    if (-not $key -or -not $lvl) { continue }
    $norm = switch ($lvl.ToUpper()) {
      "REQUIRED"               { "MANDATORY" }
      "CONDITIONALLY REQUIRED" { "CONDITIONAL" }
      "RECOMMENDED"            { "RECOMMENDED" }
      "OPTIONAL"               { "OPTIONAL" }
      default                  { $null }
    }
    if (-not $norm) { continue }
    $leaf = if ($key -match '_') { $key.Substring($key.LastIndexOf('_') + 1) } else { $key }
    $rows.Add("($(SqlStr $key), $(SqlStr $leaf), $(SqlStr $norm), $(SqlStr $lvl))")
  }
  if ($rows.Count -eq 0) { continue }

  # 全码优先，叶子名兜底；同一个字段只取优先级最高的一条
  $sql = @"
with src(fullkey, leaf, lvl, raw) as (values $($rows -join ",`n")),
matched as (
  select mf.id as field_id, s.lvl, s.raw,
         row_number() over (partition by mf.id
                            order by case when mf.field_key = s.fullkey then 1 else 2 end) as rn
  from marketplace_fields mf
  join src s
    on mf.field_key = s.fullkey
    or lower(mf.field_key) = lower(s.leaf)
  where mf.template_version_id = '$($tv.id)'
)
update marketplace_fields mf
   set requirement_level = m.lvl, requirement_raw = m.raw
  from matched m
 where mf.id = m.field_id and m.rn = 1;
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { Write-Host "  $($tv.template_code) 失败: $($r.error)" -ForegroundColor Red; continue }

  $n = (Invoke-SbSql -SqlText "select count(*) as n from marketplace_fields where template_version_id='$($tv.id)' and requirement_level is not null;" -EnvMap $envMap).data[0].n
  $tot = (Invoke-SbSql -SqlText "select count(*) as n from marketplace_fields where template_version_id='$($tv.id)';" -EnvMap $envMap).data[0].n
  Write-Host "  $($tv.template_code): $n / $tot" -ForegroundColor Green
}
Write-Host "`n=== 完成 ===" -ForegroundColor Green
