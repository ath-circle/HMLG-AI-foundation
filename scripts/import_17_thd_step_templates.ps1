# =============================================================
# import_17_thd_step_templates.ps1
# THD（Home Depot）三种 STEP 模板导入
#
# THD 每个商品分阶段交三份表（都是 Stibo STEP smart sheet）：
#   ItemCreate   建品：8 个字段，所有类目完全一样 → 子平台 HD_ITEM_CREATE，一份模板
#   ItemDetail   补资料：230–240 个字段，按 THD 类目不同 → HD 本身，按类目
#   SupplyChain  供应链：100 个字段，所有类目完全一样 → 子平台 HD_SUPPLY_CHAIN，一份模板
# （2026-09-14 按字段 GUID 指纹逐个文件比对确认）
#
# STEP 表结构（Excel 1-based 行号）：
#   数据表   第 3 行 字段 GUID（= field_key）   第 10 行 字段名   第 11 行起 数据
#   STEPSmartSheetSettings  第 12 行 数据类型  第 14 行 默认单位（unece.unit.INH / LBR）
#   STEPLOV  每行一个字段：A 列 GUID（可能带 _VAR _#n 变体后缀），C 列起是选项
#   必填 / 只读不在表头，而在数据格的填充色上（封面说明）：
#     浅蓝 FFC5D9F1 = 必填   黄 FFFCFAA6 = 只读（平台自己填的）   其他 = 选填
#   下载下来的 ItemDetail / SupplyChain 已经带着商品行，所以按数据行的颜色判断。
#
# 旧的 6 份 HD ItemCreate 类目模板（import_13）停用；那 6 个类目改挂 ItemDetail。
# 可以重复跑：已存在的模板版本跳过，字段按位置覆盖。
# =============================================================
. "$PSScriptRoot\lib_xlsx.ps1"
. "$PSScriptRoot\lib_supabase.ps1"
Add-Type -AssemblyName System.IO.Compression.FileSystem

$envMap = Get-SbEnv
$root = "C:\Users\user\Desktop\Yuan\taxonomy spec ai listing\Marketplace posting Templates\THD"

$BLUE = 'FFC5D9F1'; $YELLOW = 'FFFCFAA6'
$UNIT = @{ 'unece.unit.INH' = 'in'; 'unece.unit.LBR' = 'lb'; 'unece.unit.FOT' = 'ft'; 'unece.unit.CMT' = 'cm'; 'unece.unit.KGM' = 'kg' }

# ItemDetail：文件 → 我们的类目名。同一 THD 类目有多个日期的取最新；
# Sofa / Sofa Sets / 9745_Sofa Sets 字段完全一样，只取 Sofa。
# THD 的 "Upholstered" 按字段集分成 4 套（扶手椅、餐凳、餐椅、餐桌椅套装），各自一个类目。
$detail = @(
  @{ file = '2026-07.20_ItemDetail_Bookcases.xlsm';    cat = 'Accent Bookcases' }
  @{ file = '2026-07.20_ItemDetail_Bunk Bed.xlsm';     cat = 'Bunk Beds' }
  @{ file = '2026-07.13_ItemDetail_Chest.xlsm';        cat = 'Chest of Drawers' }
  @{ file = '2026-07.13_ItemDetail_Dresser.xlsm';      cat = 'Dressers' }
  @{ file = '2026-07.13_ItemDetail_Dining Table.xlsm'; cat = 'Dining Tables' }
  @{ file = '2026-07.13_ItemDetail_Kids Chair.xlsm';   cat = 'Kids Chairs' }
  @{ file = '2026-07.14_ItemDetail_Toy Box.xlsm';      cat = 'Toy Boxes' }
  @{ file = '2026-07.20_ItemDetail_Loveseat.xlsm';     cat = 'Loveseats' }
  @{ file = '2026-07.20_ItemDetail_Nighstands.xlsm';   cat = 'Nightstands' }
  @{ file = '2026-07.13_ItemDetail_Recliner.xlsm';     cat = 'Recliners' }
  @{ file = '2026-07.13_ItemDetail_Sectionals.xlsm';   cat = 'Sectionals' }
  @{ file = '2026-07.20_ItemDetail_Sofa.xlsm';         cat = 'Sofas' }
  @{ file = '2026-07.20_ItemDetail_UPH.xlsm';          cat = 'Arm Chair' }
  @{ file = '2026-07.13_ItemDetail_Dining Bench.xlsm'; cat = 'Dining Bench' }
  @{ file = '2026-07.13_ItemDetail_Dining Chair.xlsm'; cat = 'Dining Chair' }
  @{ file = '2026-07.13_ItemDetail_Dining Sets.xlsm';  cat = 'Dining Sets' }
)
$jobs = @()
foreach ($d in $detail) { $jobs += @{ mp = 'HD'; kind = 'ITEM_DETAIL'; file = $d.file; cat = $d.cat } }
$jobs += @{ mp = 'HD_ITEM_CREATE';  kind = 'ITEM_CREATE';  file = '2026-06.26_ItemCreate_Sofas.xlsm';   cat = 'All Items' }
$jobs += @{ mp = 'HD_SUPPLY_CHAIN'; kind = 'SUPPLY_CHAIN'; file = 'SupplyChain Tue Jul 14_Sofa.xlsm';   cat = 'All Items' }

function ColLetter($n) {
  $s = ""; $x = $n
  while ($x -gt 0) { $m = ($x - 1) % 26; $s = [char](65 + $m) + $s; $x = [int](($x - $m - 1) / 26) }
  return $s
}

function Run($sql, $what) {
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { throw "$what 失败: $($r.error)" }
  return $r.data
}

# 数据表每个数据格的填充色：返回 col -> 颜色列表（第 $fromRow 行起）
function Get-DataFills($path, $sheet, $fromRow) {
  $zip = [IO.Compression.ZipFile]::OpenRead($path)
  try {
    function GT($n) { $e = $zip.GetEntry($n); if (-not $e) { return $null }; (New-Object IO.StreamReader($e.Open(), [Text.Encoding]::UTF8)).ReadToEnd() }
    $wb = [xml](GT "xl/workbook.xml"); $rl = [xml](GT "xl/_rels/workbook.xml.rels")
    $rm = @{}; foreach ($r in $rl.Relationships.Relationship) { $rm[$r.Id] = $r.Target }
    $target = $null
    foreach ($s in $wb.workbook.sheets.sheet) { if ($s.name -eq $sheet) { $target = "xl/" + ($rm[$s.GetAttribute("r:id")] -replace '^/xl/', '') } }
    $st = [xml](GT "xl/styles.xml")
    $fills = @($st.styleSheet.fills.fill); $xfs = @($st.styleSheet.cellXfs.xf)
    $doc = [xml](GT $target)
    $out = @{}
    foreach ($row in $doc.worksheet.sheetData.row) {
      if ([int]$row.r -lt $fromRow) { continue }
      foreach ($c in $row.c) {
        if (-not $c.s) { continue }
        $col = 0; foreach ($ch in ($c.r -replace '[0-9]', '').ToCharArray()) { $col = $col * 26 + ([int][char]$ch - 64) }
        $rgb = $fills[[int]$xfs[[int]$c.s].fillId].patternFill.fgColor.rgb
        if (-not $out[$col]) { $out[$col] = New-Object System.Collections.ArrayList }
        [void]$out[$col].Add("$rgb")
      }
    }
    return $out
  } finally { $zip.Dispose() }
}

# -------------------------------------------------------------
# 平台：两个 HD 子平台；旧的 HD ItemCreate 类目模板停用
# -------------------------------------------------------------
Run @"
insert into marketplaces (marketplace_code, marketplace_name, parent_marketplace_id, default_market, notes, active)
select v.code, v.name, hd.id, 'US', v.notes, true
  from (values
    ('HD_ITEM_CREATE',  'Home Depot · Item Create',  'THD 建品表（ItemCreate），所有类目同一份模板；文案沿用 HD 的审核文案'),
    ('HD_SUPPLY_CHAIN', 'Home Depot · Supply Chain', 'THD 供应链表（SupplyChain），所有类目同一份模板；文案沿用 HD 的审核文案')
  ) as v(code, name, notes)
  cross join (select id from marketplaces where marketplace_code = 'HD') hd
on conflict (marketplace_code) do nothing;

update template_versions
   set status = 'RETIRED', retired_at = now()
 where marketplace_id = (select id from marketplaces where marketplace_code = 'HD')
   and parse_profile = 'HD_TEMPLATE_PARSER' and status = 'ACTIVE';
"@ "建子平台 / 停用旧模板" | Out-Null

$summary = @()
foreach ($j in $jobs) {
  $path = Join-Path $root $j.file
  Write-Host "→ [$($j.mp)] $($j.cat)  ($($j.file))" -ForegroundColor Cyan

  $z = [IO.Compression.ZipFile]::OpenRead($path)
  $wb = [xml](New-Object IO.StreamReader($z.GetEntry("xl/workbook.xml").Open())).ReadToEnd(); $z.Dispose()
  $sheet = @($wb.workbook.sheets.sheet | Where-Object { -not $_.state -and $_.name -ne 'Cover' -and $_.name -ne 'Error Products' })[0].name

  $rows = Read-XlsxSheet -Path $path -SheetName $sheet
  $set  = Read-XlsxSheet -Path $path -SheetName 'STEPSmartSheetSettings'
  $lovR = Read-XlsxSheet -Path $path -SheetName 'STEPLOV'
  $fillsByCol = Get-DataFills $path $sheet 11

  # 选项：同一个 GUID 的变体行合并
  $lov = @{}
  foreach ($lr in $lovR) {
    $g = ("$($lr[1])" -split '_')[0]
    if (-not $g) { continue }
    if (-not $lov[$g]) { $lov[$g] = New-Object System.Collections.ArrayList }
    foreach ($k in ($lr.Keys | Where-Object { $_ -ge 3 } | Sort-Object)) {
      $v = "$($lr[$k])".Trim()
      if ($v -and -not $lov[$g].Contains($v)) { [void]$lov[$g].Add($v) }
    }
  }

  $keyR = $rows[2]; $nameR = $rows[9]
  $maxCol = ($keyR.Keys | Measure-Object -Maximum).Maximum
  $fields = @()
  $seen = @{}
  for ($c = 2; $c -le $maxCol; $c++) {
    $key = "$($keyR[$c])".Trim()
    $name = "$($nameR[$c])".Trim()
    if (-not $key) { continue }
    if (-not $seen.ContainsKey($key)) { $seen[$key] = 0 }
    $seen[$key]++

    $fl = @($fillsByCol[$c] | Where-Object { $_ })
    $readOnly = $fl.Count -gt 0 -and @($fl | Where-Object { $_ -ne $YELLOW }).Count -eq 0
    $mand = -not $readOnly -and (($fl -contains $BLUE) -or $name.StartsWith('*'))
    $reqRaw = if ($readOnly) { 'READ_ONLY(yellow)' } elseif ($fl -contains $BLUE) { 'MANDATORY(blue)' } elseif ($name.StartsWith('*')) { '*' } else { '' }

    $dtRaw = "$($set[11][$c])".Trim()
    $dt = switch -regex ($dtRaw) { '^(number|integer|fraction|numeric_text)$' { 'NUMBER' } 'date' { 'DATE' } default { 'TEXT' } }
    $unitRaw = "$($set[13][$c])".Trim()
    $allowed = if ($lov[$key]) { @($lov[$key]) } else { $null }

    $fields += [ordered]@{
      col = $c; letter = (ColLetter $c); fkey = $key; inst = $seen[$key]
      disp = $name.TrimStart('*', ' '); dtraw = $dtRaw; dt = $dt
      unit = $(if ($UNIT[$unitRaw]) { $UNIT[$unitRaw] } elseif ($unitRaw) { $unitRaw } else { $null })
      reqraw = $reqRaw; req = $(if ($mand) { 'MANDATORY' } elseif ($readOnly) { $null } else { 'OPTIONAL' })
      allowed = $allowed
      vcfg = $(if ($readOnly) { @{ read_only = $true } } else { @{} })
    }
  }

  # 类目 + 模板
  $tplCode = 'HD_' + ($j.kind -replace 'ITEM_', '') + '_' + (($j.cat.ToUpper() -replace '[^A-Z0-9]+', '_').Trim('_'))
  $hash = (Get-FileHash -Path $path -Algorithm SHA256).Hash
  $sheets = ConvertTo-Json -Compress -Depth 5 -InputObject @(@{ seq = 1; name = $sheet; role = 'PRIMARY'; cardinality = 'ONE_PER_ITEM'; data_start_row = 11 })
  $struct = ConvertTo-Json -Compress -InputObject @{ vendor_format = 'STIBO_STEP'; template_kind = $j.kind; has_item_rows = ($j.kind -ne 'ITEM_CREATE') }
  $ids = Run @"
with mp as (select id from marketplaces where marketplace_code = $(SqlStr $j.mp)),
cat as (
  insert into marketplace_categories (marketplace_id, external_category_code, category_name)
  select id, $(SqlStr $sheet), $(SqlStr $j.cat) from mp
  on conflict (marketplace_id, external_category_code, category_name) do update set updated_at = now(), active = true
  returning id, marketplace_id
),
sf as (
  insert into source_files (source_type, file_name, file_hash, structure_type, parse_profile, status, uploaded_at)
  values ('MARKETPLACE_TEMPLATE', $(SqlStr $j.file), $(SqlStr $hash), 'KNOWN', 'HD_STEP_PARSER', 'PARSED', now())
  on conflict (file_hash) do update set status = 'PARSED'
  returning id
),
tv as (
  insert into template_versions (template_code, version, marketplace_id, marketplace_category_id, source_file_id,
                                 file_name, output_format, key_strategy, row_roles, sheets, parse_profile,
                                 template_structure, status, activated_at)
  select $(SqlStr $tplCode), 1, cat.marketplace_id, cat.id, (select id from sf), $(SqlStr $j.file), 'XLSM', 'GUID_ROW',
         '{"3":"FIELD_KEY","10":"DISPLAY_NAME"}'::jsonb, $(SqlStr $sheets)::jsonb, 'HD_STEP_PARSER',
         $(SqlStr $struct)::jsonb, 'ACTIVE', now()
    from cat
  on conflict (template_code, version) do nothing
  returning id
)
select (select id from cat) as cat_id, (select marketplace_id from cat) as mp_id,
       coalesce((select id from tv), (select id from template_versions where template_code = $(SqlStr $tplCode) and version = 1)) as tv_id;
"@ "类目/模板写入"
  $catId = $ids[0].cat_id; $mpId = $ids[0].mp_id; $tvId = $ids[0].tv_id

  $json = ConvertTo-Json -Compress -Depth 6 -InputObject @($fields)
  Run @"
insert into marketplace_fields (template_version_id, marketplace_id, marketplace_category_id, sheet_name, column_index,
                                column_letter, field_key, field_instance, display_name, data_type_raw, data_type, unit,
                                requirement_raw, requirement_level, is_multi_value, allowed_values, validation_config, active)
select $(SqlStr $tvId)::uuid, $(SqlStr $mpId)::uuid, $(SqlStr $catId)::uuid, $(SqlStr $sheet), x.col, x.letter,
       x.fkey, x.inst, x.disp, nullif(x.dtraw, ''), x.dt, x.unit, nullif(x.reqraw, ''), x.req, false,
       case when jsonb_typeof(x.allowed) = 'array' then x.allowed end, coalesce(x.vcfg, '{}'::jsonb),
       -- 只读（黄色）是平台自己填的：不参与映射、导出也不写
       not coalesce((x.vcfg->>'read_only')::boolean, false)
  from jsonb_to_recordset($(SqlStr $json)::jsonb)
       as x(col int, letter text, fkey text, inst int, disp text, dtraw text, dt text, unit text,
            reqraw text, req text, allowed jsonb, vcfg jsonb)
on conflict (template_version_id, sheet_name, column_index) do update set
  field_key = excluded.field_key, field_instance = excluded.field_instance, display_name = excluded.display_name,
  data_type_raw = excluded.data_type_raw, data_type = excluded.data_type, unit = excluded.unit,
  requirement_raw = excluded.requirement_raw, requirement_level = excluded.requirement_level,
  allowed_values = excluded.allowed_values, validation_config = excluded.validation_config, active = excluded.active;
"@ "字段写入" | Out-Null

  $m = @($fields | Where-Object { $_.req -eq 'MANDATORY' }).Count
  $ro = @($fields | Where-Object { $_.vcfg.read_only }).Count
  $av = @($fields | Where-Object { $_.allowed }).Count
  Write-Host ("    {0} 个字段：必填 {1}，只读 {2}，有选项 {3}" -f $fields.Count, $m, $ro, $av) -ForegroundColor Green
  $summary += [pscustomobject]@{ mp = $j.mp; cat = $j.cat; sheet = $sheet; fields = $fields.Count; mandatory = $m; read_only = $ro; with_options = $av }
}

$summary | Format-Table -AutoSize | Out-String -Width 200
