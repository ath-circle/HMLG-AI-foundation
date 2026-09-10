# =============================================================
# import_14_backfill_requirement.ps1
# 补两个平台的 requirement_level
#
# Overstock：必填级别不是文字，是字段名行单元格的样式。
#   模板左上角有图例：C2=Required / C3=Optional / C4=Conditionally Required。
#   做法是逐文件先读图例那三格用的样式号，再拿字段名行的样式号去比对——
#   不写死样式号，所以不同文件用不同样式索引也不会错。
#
# Walmart：必填级别在隐藏 sheet "Hidden_product_content_and_sit" 里，
#   第1行是字段码、第3行是 Requirement Level，按字段码对应回去。
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv
$root = "C:\Users\user\Desktop\Yuan\taxonomy spec ai listing\Marketplace posting Templates"
Add-Type -AssemblyName System.IO.Compression.FileSystem

# 读某个 sheet 里每个单元格的样式号：返回 @{ "行号" = @{ 列号 = 样式号 } }
function Get-CellStyles {
  param([string]$Path, [string]$SheetName, [int[]]$Rows)
  $zip = [System.IO.Compression.ZipFile]::OpenRead($Path)
  try {
    function GT($n){ $e=$zip.Entries|Where-Object{$_.FullName -eq $n}; if(-not $e){return $null}
                     $sr=New-Object System.IO.StreamReader($e.Open(),[System.Text.Encoding]::UTF8); $t=$sr.ReadToEnd(); $sr.Close(); return $t }
    $wb=[xml](GT "xl/workbook.xml"); $rl=[xml](GT "xl/_rels/workbook.xml.rels")
    $rm=@{}; foreach($r in $rl.Relationships.Relationship){$rm[$r.Id]=$r.Target}
    $target=$null
    foreach($s in $wb.workbook.sheets.sheet){
      if($s.name -eq $SheetName){ $t=$rm[$s.GetAttribute("r:id")]; if(-not $t.StartsWith("/")){$t="xl/"+$t}; $target=$t -replace "^xl/\.\./","" }
    }
    if (-not $target) { return @{} }
    $doc = New-Object System.Xml.XmlDocument
    $doc.LoadXml((GT $target))
    $sd = $null
    foreach ($n in $doc.DocumentElement.ChildNodes) { if ($n.LocalName -eq "sheetData") { $sd = $n } }
    $out = @{}
    foreach ($row in $sd.ChildNodes) {
      if ($row.NodeType -ne [System.Xml.XmlNodeType]::Element -or $row.LocalName -ne 'row') { continue }
      $rNum = [int]$row.GetAttribute("r")
      if ($Rows -notcontains $rNum) { continue }
      $cells = @{}
      foreach ($c in $row.ChildNodes) {
        if ($c.NodeType -ne [System.Xml.XmlNodeType]::Element) { continue }
        $ref = $c.GetAttribute("r"); $letters = ($ref -replace '[0-9]','')
        $idx = 0; foreach ($ch in $letters.ToCharArray()) { $idx = $idx*26 + ([int][char]$ch - 64) }
        $cells[$idx] = $c.GetAttribute("s")
      }
      $out[$rNum] = $cells
    }
    return $out
  } finally { $zip.Dispose() }
}

# -------------------------------------------------------------
# ① Overstock
# -------------------------------------------------------------
Write-Host "######## Overstock ########" -ForegroundColor Magenta
$r = Invoke-SbSql -SqlText "select id from marketplaces where marketplace_code='OVSTK';" -EnvMap $envMap
$ovstkId = $r.data[0].id

$sqlT = @"
select tv.id, tv.file_name, mc.external_category_code as sheet_name
from template_versions tv join marketplace_categories mc on mc.id = tv.marketplace_category_id
where tv.marketplace_id = '$ovstkId';
"@
$tvs = (Invoke-SbSql -SqlText $sqlT -EnvMap $envMap).data

foreach ($tv in $tvs) {
  $path = Join-Path $root "Overstock\$($tv.file_name)"
  if (-not (Test-Path $path)) { Write-Host "  找不到文件 $($tv.file_name)" -ForegroundColor Yellow; continue }

  # 图例在第 2/3/4 行第 3 列；字段名在第 7 行
  $styles = Get-CellStyles -Path $path -SheetName $tv.sheet_name -Rows @(2,3,4,7)
  $legend = @{}
  if ($styles[2] -and $styles[2][3]) { $legend[$styles[2][3]] = "MANDATORY" }
  if ($styles[3] -and $styles[3][3]) { $legend[$styles[3][3]] = "OPTIONAL" }
  if ($styles[4] -and $styles[4][3]) { $legend[$styles[4][3]] = "CONDITIONAL" }
  if ($legend.Count -eq 0) { Write-Host "  $($tv.sheet_name): 读不到图例，跳过" -ForegroundColor Yellow; continue }

  $updates = New-Object System.Collections.Generic.List[string]
  foreach ($col in $styles[7].Keys) {
    $lvl = $legend[$styles[7][$col]]
    if ($lvl) { $updates.Add("($col, $(SqlStr $lvl))") }
  }
  if ($updates.Count -eq 0) { continue }

  for ($x = 0; $x -lt $updates.Count; $x += 150) {
    $chunk = $updates.GetRange($x, [Math]::Min(150, $updates.Count - $x))
    $sql = @"
update marketplace_fields mf set requirement_level = v.lvl, requirement_raw = '(cell style)'
from (values $($chunk -join ",")) as v(col, lvl)
where mf.template_version_id = '$($tv.id)' and mf.column_index = v.col;
"@
    $rr = Invoke-SbSql -SqlText $sql -EnvMap $envMap
    if (-not $rr.ok) { Write-Host "  更新失败: $($rr.error)" -ForegroundColor Red; break }
  }
  Write-Host "  $($tv.sheet_name): $($updates.Count) 个字段补上必填级别" -ForegroundColor Green
}

# -------------------------------------------------------------
# ② Walmart
# -------------------------------------------------------------
Write-Host "`n######## Walmart ########" -ForegroundColor Magenta
. "$PSScriptRoot\lib_xlsx.ps1"
$r = Invoke-SbSql -SqlText "select id from marketplaces where marketplace_code='WMDV';" -EnvMap $envMap
$wmId = $r.data[0].id
$tvs = (Invoke-SbSql -SqlText "select tv.id, tv.file_name from template_versions tv where tv.marketplace_id='$wmId';" -EnvMap $envMap).data

foreach ($tv in $tvs) {
  $path = Join-Path $root "Walmart\$($tv.file_name)"
  if (-not (Test-Path $path)) { continue }
  $h = Read-XlsxSheet -Path $path -SheetName "Hidden_product_content_and_sit"
  if ($h.Count -lt 3) { continue }
  $mx = 0; foreach ($k in $h[0].Keys) { if ($k -gt $mx) { $mx = $k } }

  $pairs = New-Object System.Collections.Generic.List[string]
  $seen = @{}
  for ($c = 1; $c -le $mx; $c++) {
    $key = "$($h[0][$c])".Trim()
    $lvl = "$($h[2][$c])".Trim()
    if (-not $key -or -not $lvl -or $seen.ContainsKey($key)) { continue }
    $seen[$key] = $true
    $norm = switch -Wildcard ($lvl.ToUpper()) {
      "REQUIRED"      { "MANDATORY" }
      "CONDITION*"    { "CONDITIONAL" }
      "RECOMMENDED"   { "RECOMMENDED" }
      "OPTIONAL"      { "OPTIONAL" }
      default         { $null }
    }
    if ($norm) { $pairs.Add("($(SqlStr $key), $(SqlStr $norm), $(SqlStr $lvl))") }
  }
  if ($pairs.Count -eq 0) { continue }

  for ($x = 0; $x -lt $pairs.Count; $x += 120) {
    $chunk = $pairs.GetRange($x, [Math]::Min(120, $pairs.Count - $x))
    $sql = @"
update marketplace_fields mf set requirement_level = v.lvl, requirement_raw = v.raw
from (values $($chunk -join ",")) as v(fkey, lvl, raw)
where mf.template_version_id = '$($tv.id)' and mf.field_key = v.fkey;
"@
    $rr = Invoke-SbSql -SqlText $sql -EnvMap $envMap
    if (-not $rr.ok) { Write-Host "  更新失败: $($rr.error)" -ForegroundColor Red; break }
  }
  Write-Host "  $($tv.file_name): $($pairs.Count) 个字段码补上必填级别" -ForegroundColor Green
}

Write-Host "`n=== 完成 ===" -ForegroundColor Green
