# =============================================================
# import_13_parse_all_templates.ps1
# 把 5 个平台的历史模板全部解析进 template_versions + marketplace_fields
#
# 每个平台的表头结构完全不同，差异全部收进下面的 profile 表，
# 解析主体只有一套。新增平台 = 加一个 profile，不改代码主体。
#
# 实测结构（行号是 Excel 的 1-based 行号）：
#   WFAIR   码1 组2 必填3 名4 帮助5 类型6 默认7  数据从8    134列  CODE_ROW
#   OVSTK   组5 作用域6 名7               数据从8    272列  DISPLAY_NAME（必填靠单元格颜色，未解析）
#   AMZLEX  组2 名3 码4 必填5 示例6       数据从7    308列  CODE_ROW（码里带 #N 实例号）
#   WMDV    组2 段3 名4 码5 格式6          数据从7    154列  CODE_ROW（必填未在表头，未解析）
#   HD      GUID3 名10                    数据从11    10列  GUID_ROW（必填靠名字 * 前缀）
#   HD-BUL  名1                           数据从2      7列  DISPLAY_NAME（内容表，非建品表）
# =============================================================
. "$PSScriptRoot\lib_xlsx.ps1"
. "$PSScriptRoot\lib_supabase.ps1"

$envMap = Get-SbEnv
$root = "C:\Users\user\Desktop\Yuan\taxonomy spec ai listing\Marketplace posting Templates"

# -------------------------------------------------------------
# 平台 profile
# 行号一律用 0-based 数组下标（= Excel 行号 - 1）
# -------------------------------------------------------------
$profiles = @{
  "WFAIR" = @{
    folder = "Wayfair"; filter = "WFAIR_NewItemSetup*.xlsx"
    keyRow = 0; groupRow = 1; reqRow = 2; nameRow = 3; helpRow = 4; typeRow = 5; defRow = 6
    dataStart = 7; keyStrategy = "CODE_ROW"
    skipSheets = @("Instructions","WAYFAIR_USE_ONLY","Valid Values")
    childSheets = @("Additional Cartons","Additional Images","Additional Videos","Additional Documents","Additional Chemicals")
    catFromFile = { param($n) ($n -split " - ")[-1] -replace '\.xlsx$','' }
  }
  "OVSTK" = @{
    folder = "Overstock"; filter = "Ovstk_NewItemSetup*.xlsx"
    keyRow = 6; groupRow = 4; reqRow = $null; nameRow = 6; helpRow = $null; typeRow = 5; defRow = $null
    dataStart = 7; keyStrategy = "DISPLAY_NAME"
    skipSheets = @("Field Definitions","hs"); childSheets = @()
    catFromFile = { param($n) ($n -split " - ")[-1] -replace '\.xlsx$','' }
  }
  "AMZLEX" = @{
    folder = "Amazon"; filter = "LEXKQ01_*.xlsm"
    keyRow = 3; groupRow = 1; reqRow = 4; nameRow = 2; helpRow = $null; typeRow = $null; defRow = 5
    dataStart = 6; keyStrategy = "CODE_ROW"
    skipSheets = @("Instructions","Dropdown Lists","Conditions List"); childSheets = @()
    catFromFile = { param($n) ($n -split " - ")[-1] -replace '\.xlsm$','' }
  }
  "WMDV" = @{
    folder = "Walmart"; filter = "WM_NewItemSetup*.xlsx"
    keyRow = 4; groupRow = 1; reqRow = $null; nameRow = 3; helpRow = 2; typeRow = 5; defRow = $null
    dataStart = 6; keyStrategy = "CODE_ROW"
    skipSheets = @("Hidden_product_content_and_sit","Data Definitions"); childSheets = @()
    catFromFile = { param($n) ($n -split "_")[-1] -replace '\.xlsx$','' }
  }
  "HD" = @{
    folder = "THD"; filter = "*_ItemCreate_*.xlsm"
    keyRow = 2; groupRow = $null; reqRow = $null; nameRow = 9; helpRow = $null; typeRow = $null; defRow = $null
    dataStart = 10; keyStrategy = "GUID_ROW"
    skipSheets = @("Cover","STEPChanges","STEPSettings","STEPSmartSheetModelInfo","STEPLocalization","STEPLOV","STEPSmartSheetSettings")
    childSheets = @()
    catFromFile = { param($n) ($n -split "_ItemCreate_")[-1] -replace '\.xlsm$','' }
  }
}

function Normalize-Req($raw) {
  $r = "$raw".Trim().ToUpper()
  if (-not $r) { return $null }
  if ($r -eq "REQUIRED" -or $r -eq "MANDATORY") { return "MANDATORY" }
  if ($r -like "CONDITION*") { return "CONDITIONAL" }
  if ($r -eq "RECOMMENDED") { return "RECOMMENDED" }
  if ($r -eq "OPTIONAL" -or $r -eq "ADDITIONAL") { return "OPTIONAL" }
  return $null
}
function ColLetter($n) {
  $s=""; $x=$n
  while ($x -gt 0) { $m=($x-1)%26; $s=[char](65+$m)+$s; $x=[int](($x-$m-1)/26) }
  return $s
}
function GetRow($rows, $idx) { if ($idx -eq $null -or $idx -ge $rows.Count) { return @{} } return $rows[$idx] }

# -------------------------------------------------------------
# 主循环
# -------------------------------------------------------------
$summary = New-Object System.Collections.Generic.List[object]

foreach ($mpCode in @("WFAIR","OVSTK","AMZLEX","WMDV","HD")) {
  $prof = $profiles[$mpCode]
  Write-Host "`n######## $mpCode ########" -ForegroundColor Magenta

  $r = Invoke-SbSql -SqlText "select id from marketplaces where marketplace_code=$(SqlStr $mpCode);" -EnvMap $envMap
  if (-not $r.ok -or $r.data.Count -eq 0) { Write-Host "  平台 $mpCode 不存在，跳过" -ForegroundColor Yellow; continue }
  $mpId = $r.data[0].id

  $files = Get-ChildItem -Path (Join-Path $root $prof.folder) -Filter $prof.filter -File
  foreach ($f in $files) {
    $catName = (& $prof.catFromFile $f.Name).Trim()
    Write-Host "  → $catName  ($($f.Name))" -ForegroundColor Cyan

    # 找主 sheet
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead($f.FullName)
    $e = $zip.Entries | Where-Object { $_.FullName -eq 'xl/workbook.xml' }
    $sr = New-Object System.IO.StreamReader($e.Open()); $wb = [xml]$sr.ReadToEnd(); $zip.Dispose()
    $allSheets = @($wb.workbook.sheets.sheet | ForEach-Object { $_.name })
    $dataSheets = @($allSheets | Where-Object { $prof.skipSheets -notcontains $_ })
    if ($dataSheets.Count -eq 0) { Write-Host "    没有可解析的 sheet，跳过" -ForegroundColor Yellow; continue }
    $primarySheet = $dataSheets[0]
    $childList = @($dataSheets | Where-Object { $_ -ne $primarySheet -and $prof.childSheets -contains $_ })

    # 模板分类
    $sqlCat = @"
insert into marketplace_categories (marketplace_id, external_category_code, category_name)
values ($(SqlStr $mpId)::uuid, $(SqlStr $primarySheet), $(SqlStr $catName))
on conflict (marketplace_id, external_category_code, category_name) do update set updated_at = now()
returning id;
"@
    $rc = Invoke-SbSql -SqlText $sqlCat -EnvMap $envMap
    if (-not $rc.ok) { Write-Host "    分类写入失败: $($rc.error)" -ForegroundColor Red; continue }
    $catId = $rc.data[0].id

    # sheets / row_roles 描述
    $sheetDefs = @(@{ name=$primarySheet; role="PRIMARY"; cardinality="ONE_PER_ITEM"; data_start_row=($prof.dataStart+1); seq=1 })
    $sq = 2
    foreach ($cs in $childList) { $sheetDefs += @{ name=$cs; role="CHILD"; cardinality="MANY_PER_ITEM"; data_start_row=7; seq=$sq }; $sq++ }
    $roles = @{}
    if ($prof.keyRow   -ne $null) { $roles["$($prof.keyRow+1)"]   = "FIELD_KEY" }
    if ($prof.groupRow -ne $null) { $roles["$($prof.groupRow+1)"] = "GROUP" }
    if ($prof.reqRow   -ne $null) { $roles["$($prof.reqRow+1)"]   = "REQUIREMENT" }
    if ($prof.nameRow  -ne $null) { $roles["$($prof.nameRow+1)"]  = "DISPLAY_NAME" }
    if ($prof.helpRow  -ne $null) { $roles["$($prof.helpRow+1)"]  = "HELP" }
    if ($prof.typeRow  -ne $null) { $roles["$($prof.typeRow+1)"]  = "DATA_TYPE" }
    if ($prof.defRow   -ne $null) { $roles["$($prof.defRow+1)"]   = "DEFAULT" }

    $tplCode = "{0}_{1}" -f $mpCode, ($catName.ToUpper() -replace '[^A-Z0-9]+','_').Trim('_')
    $fileHash = (Get-FileHash -Path $f.FullName -Algorithm SHA256).Hash
    $fmt = if ($f.Extension -eq ".xlsm") { "XLSM" } else { "XLSX" }

    $sqlTv = @"
insert into source_files (source_type, file_name, file_hash, structure_type, parse_profile, status, uploaded_at)
values ('MARKETPLACE_TEMPLATE', $(SqlStr $f.Name), $(SqlStr $fileHash), 'KNOWN', $(SqlStr "${mpCode}_TEMPLATE_PARSER"), 'PARSED', now())
on conflict (file_hash) do update set status='PARSED' returning id;
"@
    $rf = Invoke-SbSql -SqlText $sqlTv -EnvMap $envMap
    $srcFileId = if ($rf.ok -and $rf.data.Count -gt 0) { $rf.data[0].id } else { $null }

    $sqlTemplate = @"
insert into template_versions
  (template_code, version, marketplace_id, marketplace_category_id, source_file_id, file_name,
   output_format, key_strategy, row_roles, sheets, parse_profile, status)
values ($(SqlStr $tplCode), 1, $(SqlStr $mpId)::uuid, $(SqlStr $catId)::uuid,
        $(if ($srcFileId) { "$(SqlStr $srcFileId)::uuid" } else { "null" }), $(SqlStr $f.Name),
        $(SqlStr $fmt), $(SqlStr $prof.keyStrategy),
        $(SqlStr ($roles | ConvertTo-Json -Compress))::jsonb,
        $(SqlStr (ConvertTo-Json -InputObject $sheetDefs -Compress -Depth 5))::jsonb,
        $(SqlStr "${mpCode}_TEMPLATE_PARSER"), 'ACTIVE')
on conflict (template_code, version) do update set
  sheets = excluded.sheets, row_roles = excluded.row_roles, source_file_id = excluded.source_file_id
returning id;
"@
    $rt = Invoke-SbSql -SqlText $sqlTemplate -EnvMap $envMap
    if (-not $rt.ok) { Write-Host "    模板写入失败: $($rt.error)" -ForegroundColor Red; continue }
    $tvId = $rt.data[0].id

    # ----- 逐 sheet 解析字段 -----
    $fieldRows = New-Object System.Collections.Generic.List[string]
    $totalFields = 0
    foreach ($sheetName in (@($primarySheet) + $childList)) {
      $rows = Read-XlsxSheet -Path $f.FullName -SheetName $sheetName
      if ($rows.Count -eq 0) { continue }
      $keyR  = GetRow $rows $prof.keyRow
      $nameR = GetRow $rows $prof.nameRow
      $grpR  = GetRow $rows $prof.groupRow
      $reqR  = GetRow $rows $prof.reqRow
      $helpR = GetRow $rows $prof.helpRow
      $typeR = GetRow $rows $prof.typeRow
      $defR  = GetRow $rows $prof.defRow

      $maxCol = 0
      foreach ($k in $keyR.Keys)  { if ($k -gt $maxCol) { $maxCol = $k } }
      foreach ($k in $nameR.Keys) { if ($k -gt $maxCol) { $maxCol = $k } }

      $seen = @{}
      for ($c = 1; $c -le $maxCol; $c++) {
        $rawKey  = "$($keyR[$c])".Trim()
        $rawName = "$($nameR[$c])".Trim()
        if (-not $rawKey -and -not $rawName) { continue }

        $fieldKey = if ($prof.keyStrategy -eq "DISPLAY_NAME") { $rawName } else { $rawKey }
        if (-not $fieldKey) { continue }

        # Amazon 的码里自带 #N 实例号，抽出来并归一化 key
        $instance = 1
        if ($fieldKey -match '#(\d+)') {
          $instance = [int]$Matches[1]
          $fieldKey = $fieldKey -replace '#\d+', ''
        } else {
          if (-not $seen.ContainsKey($fieldKey)) { $seen[$fieldKey] = 0 }
          $seen[$fieldKey]++
          $instance = $seen[$fieldKey]
        }

        # THD：显示名 * 前缀 = 必填
        $reqRaw = "$($reqR[$c])".Trim()
        $reqLevel = Normalize-Req $reqRaw
        $display = $rawName
        if ($mpCode -eq "HD" -and $display -like '`**') {
          $reqLevel = "MANDATORY"; $reqRaw = "*"
          $display = $display.TrimStart('*',' ')
        }

        $help = "$($helpR[$c])".Trim()
        $dtRaw = "$($typeR[$c])".Trim()
        $isMulti = ($help -match "semicolon" -or $dtRaw -match "semicolon" -or $display -match '\(\+\)')
        $defVal = "$($defR[$c])".Trim()

        $fieldRows.Add(@"
($(SqlStr $tvId)::uuid, $(SqlStr $mpId)::uuid, $(SqlStr $catId)::uuid,
 $(SqlStr $sheetName), $c, $(SqlStr (ColLetter $c)),
 $(SqlStr $fieldKey), $instance,
 $(SqlStr $display), $(SqlStr "$($grpR[$c])".Trim()), $(SqlStr $help),
 $(SqlStr $dtRaw), $(SqlStr $reqRaw),
 $(if ($reqLevel) { SqlStr $reqLevel } else { "NULL" }),
 $($isMulti.ToString().ToLower()), $(SqlStr $defVal))
"@.Trim())
        $totalFields++
      }
    }

    # ----- 批量写入 -----
    $bs = 60
    for ($x = 0; $x -lt $fieldRows.Count; $x += $bs) {
      $chunk = $fieldRows.GetRange($x, [Math]::Min($bs, $fieldRows.Count - $x))
      $sqlF = @"
insert into marketplace_fields
  (template_version_id, marketplace_id, marketplace_category_id, sheet_name, column_index, column_letter,
   field_key, field_instance, display_name, field_group, help_text,
   data_type_raw, requirement_raw, requirement_level, is_multi_value, default_value)
select v.tv::uuid, v.mp::uuid, v.cat::uuid, v.sheet, v.col, v.letter,
       v.fkey, v.inst, v.disp, v.grp, v.help, v.dtraw, v.reqraw, v.reqlvl, v.multi, v.defv
from (values $($chunk -join ",`n")) as v(tv, mp, cat, sheet, col, letter, fkey, inst, disp, grp, help, dtraw, reqraw, reqlvl, multi, defv)
on conflict (template_version_id, sheet_name, column_index) do update set
  field_key = excluded.field_key, field_instance = excluded.field_instance,
  display_name = excluded.display_name, field_group = excluded.field_group, help_text = excluded.help_text,
  data_type_raw = excluded.data_type_raw, requirement_raw = excluded.requirement_raw,
  requirement_level = excluded.requirement_level, is_multi_value = excluded.is_multi_value,
  default_value = excluded.default_value;
"@
      $rr = Invoke-SbSql -SqlText $sqlF -EnvMap $envMap
      if (-not $rr.ok) { Write-Host "    字段写入失败: $($rr.error)" -ForegroundColor Red; Write-Host $chunk[0]; break }
    }
    Write-Host "    $totalFields 个字段位置" -ForegroundColor Green
    $summary.Add([pscustomobject]@{ mp=$mpCode; cat=$catName; sheet=$primarySheet; fields=$totalFields })
  }
}

Write-Host "`n######## 汇总 ########" -ForegroundColor Magenta
$summary | Group-Object mp | ForEach-Object {
  "{0,-8} {1,2} 个类目  {2,5} 个字段位置" -f $_.Name, $_.Count, ($_.Group | Measure-Object fields -Sum).Sum
}
