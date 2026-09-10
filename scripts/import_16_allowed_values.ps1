# =============================================================
# import_16_allowed_values.ps1
# 把 5 个平台的受控词表抽进 marketplace_fields.allowed_values
#
# 取值源各不相同，但归成三种机制：
#
#  A. 原生数据验证 + 定义名称  （OVSTK / AMZLEX / HD）
#     <dataValidation type="list" sqref="G8:G1048576"><formula1>hidden3</formula1>
#     definedName hidden3 = hs!$A$6:$M$6   -> 去那个区域读值
#     Amazon 套了一层 INDIRECT("名称")，剥掉即可。
#
#  B. 独立的 Valid Values sheet          （WFAIR）
#     列头是字段显示名，底下是合法值。带编号后缀的要去尾号匹配（Toxicity 1 -> Toxicity）。
#
#  C. 隐藏 sheet 的约定行                 （WMDV）
#     第 21 行是字段码，第 22 行往下是合法值，都在同一列。
#
# 三种机制的产出统一：某个模板的某一列 -> 一组合法值。
# =============================================================
. "$PSScriptRoot\lib_xlsx.ps1"
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv
$root = "C:\Users\user\Desktop\Yuan\taxonomy spec ai listing\Marketplace posting Templates"
Add-Type -AssemblyName System.IO.Compression.FileSystem

function ColToIdx([string]$letters) {
  $n = 0; foreach ($ch in $letters.ToUpper().ToCharArray()) { $n = $n*26 + ([int][char]$ch - 64) }
  return $n
}

# 读 xlsx 里的定义名称 + 全部 list 型数据验证
function Get-ValidationMap {
  param([string]$Path, [string]$SheetName)
  $zip = [System.IO.Compression.ZipFile]::OpenRead($Path)
  try {
    function GT($n){ $e=$zip.Entries|Where-Object{$_.FullName -eq $n}; if(-not $e){return $null}
                     $sr=New-Object System.IO.StreamReader($e.Open(),[System.Text.Encoding]::UTF8); $t=$sr.ReadToEnd(); $sr.Close(); return $t }
    $wbText = GT "xl/workbook.xml"
    $defined = @{}
    foreach ($m in [regex]::Matches($wbText, '<definedName name="([^"]+)"[^>]*>(.*?)</definedName>')) {
      $defined[$m.Groups[1].Value] = $m.Groups[2].Value
    }
    # 找目标 sheet 的 xml
    $wb=[xml]$wbText; $rl=[xml](GT "xl/_rels/workbook.xml.rels")
    $rm=@{}; foreach($r in $rl.Relationships.Relationship){$rm[$r.Id]=$r.Target}
    $target=$null
    foreach($s in $wb.workbook.sheets.sheet){
      if($s.name -eq $SheetName){ $t=$rm[$s.GetAttribute("r:id")]; if(-not $t.StartsWith("/")){$t="xl/"+$t}; $target=$t -replace "^xl/\.\./","" }
    }
    if (-not $target) { return @{ defined=$defined; validations=@() } }
    $sheetText = GT $target
    $vals = New-Object System.Collections.Generic.List[object]
    foreach ($m in [regex]::Matches($sheetText, '<dataValidation[^>]*type="list"[^>]*sqref="([^"]+)"[^>]*>\s*<formula1>(.*?)</formula1>')) {
      $sqref = $m.Groups[1].Value; $f1 = $m.Groups[2].Value.Trim()
      # 剥 INDIRECT("...")
      if ($f1 -match 'INDIRECT\("([^"]+)"\)') { $f1 = $Matches[1] }
      elseif ($f1 -match 'INDIRECT\(') { continue }   # INDIRECT($K$5) 这种动态的没法静态解析
      foreach ($part in ($sqref -split ' ')) {
        if ($part -match '^\$?([A-Z]+)\$?\d+') {
          $vals.Add([pscustomobject]@{ col = (ColToIdx $Matches[1]); name = $f1 })
        }
      }
    }
    return @{ defined = $defined; validations = $vals }
  } finally { $zip.Dispose() }
}

# 把 "hs!$A$5:$BJ$5" / "'Dropdown Lists'!$M$4:$M$9" 解析成值列表
function Resolve-Range {
  param([string]$Path, [string]$Ref, [hashtable]$SheetCache)
  if ($Ref -match '^\{.*\}$') {          # 字面量列表 {"A","B"}
    return @($Ref.Trim('{','}') -split ',' | ForEach-Object { $_.Trim('"',' ') } | Where-Object { $_ })
  }
  if ($Ref -notmatch "^'?([^'!]+)'?!\`$?([A-Z]+)\`$?(\d+)(?::\`$?([A-Z]+)\`$?(\d+))?$") { return @() }
  $sheet=$Matches[1]; $c1=ColToIdx $Matches[2]; $r1=[int]$Matches[3]
  $c2 = if ($Matches[4]) { ColToIdx $Matches[4] } else { $c1 }
  $r2 = if ($Matches[5]) { [int]$Matches[5] } else { $r1 }
  if (-not $SheetCache.ContainsKey($sheet)) {
    try { $SheetCache[$sheet] = Read-XlsxSheet -Path $Path -SheetName $sheet } catch { $SheetCache[$sheet] = $null }
  }
  $rows = $SheetCache[$sheet]
  if (-not $rows) { return @() }
  $out = New-Object System.Collections.Generic.List[string]
  for ($r = $r1; $r -le $r2; $r++) {
    if ($r - 1 -ge $rows.Count) { break }
    for ($c = $c1; $c -le $c2; $c++) {
      $v = "$($rows[$r-1][$c])".Trim()
      if ($v) { [void]$out.Add($v) }
    }
  }
  return @($out)
}

function Push-AllowedValues {
  param([string]$TemplateVersionId, [string]$SheetName, [hashtable]$ByCol)
  $pairs = New-Object System.Collections.Generic.List[string]
  foreach ($col in $ByCol.Keys) {
    $v = @($ByCol[$col])
    if ($v.Count -eq 0) { continue }
    $json = ($v | ConvertTo-Json -Compress)
    if ($v.Count -eq 1) { $json = "[$json]" }     # 单元素时 ConvertTo-Json 不带方括号
    $pairs.Add("($col, $(SqlStr $json)::jsonb)")
  }
  if ($pairs.Count -eq 0) { return 0 }
  $n = 0
  for ($x = 0; $x -lt $pairs.Count; $x += 60) {
    $chunk = $pairs.GetRange($x, [Math]::Min(60, $pairs.Count - $x))
    $sql = @"
update marketplace_fields mf set allowed_values = v.vals
from (values $($chunk -join ",")) as v(col, vals)
where mf.template_version_id = '$TemplateVersionId' and mf.sheet_name = $(SqlStr $SheetName) and mf.column_index = v.col;
"@
    $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
    if (-not $r.ok) { Write-Host "      写入失败: $($r.error)" -ForegroundColor Red; break }
    $n += $chunk.Count
  }
  return $n
}

$folderOf = @{ OVSTK="Overstock"; AMZLEX="Amazon"; HD="THD"; WFAIR="Wayfair"; WMDV="Walmart" }

foreach ($mp in @("OVSTK","AMZLEX","HD","WFAIR","WMDV")) {
  Write-Host "`n######## $mp ########" -ForegroundColor Magenta
  $mpId = (Invoke-SbSql -SqlText "select id from marketplaces where marketplace_code='$mp';" -EnvMap $envMap).data[0].id
  $sqlT = @"
select tv.id, tv.file_name, tv.template_code, mc.external_category_code as sheet_name
from template_versions tv join marketplace_categories mc on mc.id = tv.marketplace_category_id
where tv.marketplace_id = '$mpId';
"@
  $tvs = (Invoke-SbSql -SqlText $sqlT -EnvMap $envMap).data

  foreach ($tv in $tvs) {
    $path = Join-Path $root "$($folderOf[$mp])\$($tv.file_name)"
    if (-not (Test-Path $path)) { Write-Host "  找不到 $($tv.file_name)" -ForegroundColor Yellow; continue }
    $cache = @{}
    $byCol = @{}

    if ($mp -in @("OVSTK","AMZLEX","HD")) {
      # 机制 A
      $vm = Get-ValidationMap -Path $path -SheetName $tv.sheet_name
      foreach ($v in $vm.validations) {
        if ($byCol.ContainsKey($v.col)) { continue }
        $ref = $vm.defined[$v.name]
        if (-not $ref) { continue }
        $vals = Resolve-Range -Path $path -Ref $ref -SheetCache $cache
        if ($vals.Count -gt 0) { $byCol[$v.col] = $vals }
      }
    }
    elseif ($mp -eq "WFAIR") {
      # 机制 B：Valid Values sheet 按显示名匹配（去尾号）
      try { $vv = Read-XlsxSheet -Path $path -SheetName "Valid Values" } catch { $vv = $null }
      if (-not $vv) { Write-Host "  $($tv.template_code): 没有 Valid Values sheet" -ForegroundColor Yellow; continue }
      $flds = (Invoke-SbSql -SqlText "select column_index, display_name from marketplace_fields where template_version_id='$($tv.id)' and sheet_name=$(SqlStr $tv.sheet_name);" -EnvMap $envMap).data
      $idx = @{}
      foreach ($f in $flds) {
        $k = (("$($f.display_name)" -replace '\s+\d+$','').Trim().ToLower())
        if (-not $k) { continue }
        if (-not $idx.ContainsKey($k)) { $idx[$k] = New-Object System.Collections.Generic.List[int] }
        [void]$idx[$k].Add([int]$f.column_index)
      }
      $mxv=0; foreach($k in $vv[0].Keys){if($k -gt $mxv){$mxv=$k}}
      for ($c = 1; $c -le $mxv; $c++) {
        $hdr = "$($vv[0][$c])".Trim().ToLower()
        if (-not $hdr -or -not $idx.ContainsKey($hdr)) { continue }
        $vals = New-Object System.Collections.Generic.List[string]
        for ($i = 1; $i -lt $vv.Count; $i++) { $x = "$($vv[$i][$c])".Trim(); if ($x) { [void]$vals.Add($x) } }
        if ($vals.Count -eq 0) { continue }
        foreach ($col in $idx[$hdr]) { $byCol[$col] = @($vals) }
      }
    }
    else {
      # 机制 C：Walmart 隐藏 sheet，第 21 行是字段码，22 行往下是值
      try { $h = Read-XlsxSheet -Path $path -SheetName "Hidden_product_content_and_sit" } catch { $h = $null }
      if (-not $h -or $h.Count -lt 23) { continue }
      $mxh=0; foreach($k in $h[0].Keys){if($k -gt $mxh){$mxh=$k}}
      $keyToVals = @{}
      for ($c = 2; $c -le $mxh; $c++) {
        $k = "$($h[21][$c])".Trim()
        if (-not $k) { continue }
        $vals = New-Object System.Collections.Generic.List[string]
        for ($i = 22; $i -lt $h.Count; $i++) { $x = "$($h[$i][$c])".Trim(); if ($x) { [void]$vals.Add($x) } }
        if ($vals.Count -gt 0) { $keyToVals[$k] = @($vals) }
      }
      if ($keyToVals.Count -eq 0) { continue }
      $flds = (Invoke-SbSql -SqlText "select column_index, field_key from marketplace_fields where template_version_id='$($tv.id)';" -EnvMap $envMap).data
      # 全码精确 > 后缀匹配。不能只取「最后一个下划线之后」——
      # Armchairs_&_Accent_Chairs_chair_style 的叶子是 chair_style，不是 style。
      foreach ($f in $flds) {
        $fk = "$($f.field_key)"
        if ($keyToVals.ContainsKey($fk)) { $byCol[[int]$f.column_index] = $keyToVals[$fk]; continue }
        $best = $null
        foreach ($k in $keyToVals.Keys) {
          if ($k.ToLower().EndsWith("_" + $fk.ToLower())) {
            if (-not $best -or $k.Length -lt $best.Length) { $best = $k }   # 最短的后缀匹配最贴切
          }
        }
        if ($best) { $byCol[[int]$f.column_index] = $keyToVals[$best] }
      }
    }

    $n = Push-AllowedValues -TemplateVersionId $tv.id -SheetName $tv.sheet_name -ByCol $byCol
    if ($n -gt 0) { Write-Host "  $($tv.template_code): $n 个字段" -ForegroundColor Green }
    else { Write-Host "  $($tv.template_code): 0" -ForegroundColor DarkGray }
  }
}

Write-Host "`n=== 完成 ===" -ForegroundColor Green
