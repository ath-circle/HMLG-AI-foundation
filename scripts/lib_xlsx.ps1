# =============================================================
# lib_xlsx.ps1 · 最小化 xlsx 读取库（纯 .NET，不依赖 COM/Excel）
# 复用于所有导入脚本
# =============================================================

function Read-XlsxSheet {
  param([string]$Path, [string]$SheetName)

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::OpenRead($Path)
  try {
    function GT($n) {
      $e = $zip.Entries | Where-Object { $_.FullName -eq $n }
      if (-not $e) { return $null }
      $sr = New-Object System.IO.StreamReader($e.Open(), [System.Text.Encoding]::UTF8)
      $t = $sr.ReadToEnd(); $sr.Close(); return $t
    }
    $shared = New-Object System.Collections.ArrayList
    $ss = GT "xl/sharedStrings.xml"
    if ($ss) {
      $x = New-Object System.Xml.XmlDocument
      $x.LoadXml($ss)
      foreach ($si in $x.DocumentElement.ChildNodes) { [void]$shared.Add($si.InnerText) }
    }
    $wb = [xml](GT "xl/workbook.xml")
    $rl = [xml](GT "xl/_rels/workbook.xml.rels")
    $rm = @{}; foreach ($r in $rl.Relationships.Relationship) { $rm[$r.Id] = $r.Target }
    $target = $null
    foreach ($s in $wb.workbook.sheets.sheet) {
      if ($s.name -eq $SheetName) {
        $t = $rm[$s.GetAttribute("r:id")]
        if (-not $t.StartsWith("/")) { $t = "xl/" + $t }
        $target = $t -replace "^xl/\.\./", ""
      }
    }
    if (-not $target) { throw "Sheet not found: $SheetName" }

    $doc = New-Object System.Xml.XmlDocument
    $doc.LoadXml((GT $target))
    $sd = $null
    foreach ($n in $doc.DocumentElement.ChildNodes) { if ($n.LocalName -eq "sheetData") { $sd = $n } }

    function ColToIdx($ref) {
      $letters = ($ref -replace '[0-9]', '')
      $n = 0
      foreach ($ch in $letters.ToCharArray()) { $n = $n * 26 + ([int][char]$ch - 64) }
      return $n
    }
    function CellVal($c) {
      $t = $c.GetAttribute("t")
      if ($t -eq "inlineStr") { return $c.InnerText }
      $vn = $null
      foreach ($ch in $c.ChildNodes) { if ($ch.LocalName -eq "v") { $vn = $ch; break } }
      if (-not $vn) { return $null }
      if ($t -eq "s") {
        $i = [int]$vn.InnerText
        if ($i -lt $shared.Count) { return $shared[$i] } else { return $null }
      }
      return $vn.InnerText
    }

    # ★ 按真实 Excel 行号（r 属性）索引，不按 XML 子节点出现顺序。
    #   实测发现：ERP 导出文件的 sheetData 里混有杂散空白文本节点（#text），
    #   如果直接按 foreach 顺序 append，这些节点会被当成空行插进列表，
    #   导致后面所有行整体错位一格。同时也顺带防住了「某整行为空被 Excel 省略」
    #   导致的行号跳号问题——两种情况都会让「第 N 个出现的 row」≠「第 N 行」。
    $rowsByNum = @{}
    $maxRowNum = 0
    foreach ($row in $sd.ChildNodes) {
      if ($row.NodeType -ne [System.Xml.XmlNodeType]::Element -or $row.LocalName -ne 'row') { continue }
      $rNum = [int]$row.GetAttribute("r")
      if ($rNum -gt $maxRowNum) { $maxRowNum = $rNum }
      $cells = @{}
      foreach ($c in $row.ChildNodes) {
        if ($c.NodeType -ne [System.Xml.XmlNodeType]::Element) { continue }
        $idx = ColToIdx $c.GetAttribute("r")
        $v = CellVal $c
        if ($v -ne $null) { $cells[$idx] = $v }
      }
      $rowsByNum[$rNum] = $cells
    }
    # 返回 0-based List，索引 0 对应 Excel 第 1 行，与调用方现有的 -HeaderRowIndex 0 约定保持兼容；
    # 中间真正空缺的行号（如果有）填一个空哈希表占位，绝不让后面的行往前挪。
    $rows = New-Object System.Collections.Generic.List[object]
    for ($n = 1; $n -le $maxRowNum; $n++) {
      if ($rowsByNum.ContainsKey($n)) { $rows.Add($rowsByNum[$n]) } else { $rows.Add(@{}) }
    }
    return $rows
  } finally {
    $zip.Dispose()
  }
}

function Get-HeaderMap {
  param($Rows, [int]$HeaderRowIndex = 0)
  # $Rows 是 0-based 数组；第 $HeaderRowIndex 行是表头
  $map = @{}
  $headerRow = $Rows[$HeaderRowIndex]
  foreach ($k in $headerRow.Keys) {
    $name = ($headerRow[$k] -replace '\s+', ' ').Trim()
    if ($name) { $map[$name] = $k }
  }
  return $map
}

function Cell {
  param($Row, $HeaderMap, [string]$Name)
  if (-not $HeaderMap.ContainsKey($Name)) { return $null }
  $idx = $HeaderMap[$Name]
  if (-not $Row.ContainsKey($idx)) { return $null }
  $v = $Row[$idx]
  if ($v -eq $null) { return $null }
  $v = "$v".Trim()
  if ($v -eq "") { return $null }
  return $v
}
