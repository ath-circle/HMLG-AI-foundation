# =============================================================
# migrate_dropbox_airtable_to_supabase.ps1
#
# One-off: copy what is already in the "Dropbox Image URL" Airtable base
# (appS1dCwmmvBgqDWc) into Supabase's dropbox_media_links, so the Saved
# links table on the Dropbox Photo Export page shows the history that was
# written before dropbox-export stopped writing to Airtable (sql/98).
#
# Run sql/98_dropbox_media_links_standalone.sql FIRST - this script needs
# its last_run / batch_order columns and its case-insensitive unique index,
# and refuses to run without them.
#
# Source - pick one:
#   (default)  -Source Airtable   read the four tables through the Airtable
#                                 API. Needs AIRTABLE_PAT in .env with read
#                                 access to that base. If Airtable answers
#                                 429 "API billing plan limit exceeded" the
#                                 monthly quota is used up: wait for it to
#                                 reset, or use CSV below.
#              -Source Csv        read CSV files exported by hand from
#              -CsvDir <folder>   Airtable (table -> ... -> Download CSV).
#                                 File names must start with the table name:
#                                   Overstock (Product+Variation Pic)*.csv
#                                   Amazon*.csv   Walmart*.csv   Boscov*.csv
#                                 (the Airtable default "<Table>-Grid view.csv"
#                                 is fine). The old, retired plain "Overstock"
#                                 table is deliberately not migrated.
#
# Safe to run more than once, and safe to run after the new function is live:
#   - A row that does not exist yet is inserted with all its links.
#   - A row that already exists keeps its links untouched (they are at least
#     as new as what is in Airtable); only a missing last_run / batch_order /
#     internal_model_number is filled in from Airtable.
#   - Only the columns each marketplace's upload template uses are copied
#     (anything else in the Airtable table, e.g. Created Date, is ignored).
#
# By default this is a DRY RUN: it reads, counts and prints, and writes
# nothing. Add -Apply to write.
#
#   .\scripts\migrate_dropbox_airtable_to_supabase.ps1                 # dry run
#   .\scripts\migrate_dropbox_airtable_to_supabase.ps1 -Apply
#   .\scripts\migrate_dropbox_airtable_to_supabase.ps1 -Source Csv -CsvDir C:\temp\dbx -Apply
# =============================================================
param(
  [ValidateSet("Airtable", "Csv")][string]$Source = "Airtable",
  [string]$CsvDir,
  [switch]$Apply
)

. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv
$AT_BASE = "appS1dCwmmvBgqDWc"

# marketplace -> Supabase marketplace_code (same values dropbox-export writes:
# _shared/marketplaces.ts, and "Boscov" is used verbatim) / Airtable table id /
# CSV file-name pattern / the link columns that marketplace's template uses.
$walmartCols = @("Main Image URL") + (1..20 | ForEach-Object { "Additional Image URL $_" }) + @("Swatch Image URL")
$boscovCols  = 1..20 | ForEach-Object { "Image $_" }
$overstockCols = (1..20 | ForEach-Object { "Product Image $_" }) + (1..20 | ForEach-Object { "Variation Image $_" }) + @("Product PDF 1", "PDF 1 Type")

$targets = @(
  @{ name = "Overstock"; code = "OVSTK";  table = "tblLb784Bnpu2whGg"; csv = '^Overstock \(Product\+Variation Pic\)'; cols = $overstockCols },
  @{ name = "Amazon";    code = "AMZLEX"; table = "tbluWDUSzV24jiyZQ"; csv = '^Amazon';  cols = @("Assembly Instructions") },
  @{ name = "Walmart";   code = "WMDV";   table = "tblKmar3Ry08tXZMW"; csv = '^Walmart'; cols = $walmartCols },
  @{ name = "Boscov";    code = "Boscov"; table = "tblge2JAD2VObZ3aF"; csv = '^Boscov';  cols = $boscovCols }
)

# ---------- readers ----------
function Read-ErrorBody($err) {
  $msg = $null
  if ($err.Exception.Response) {
    try {
      $stream = $err.Exception.Response.GetResponseStream()
      if ($stream.CanSeek) { $stream.Position = 0 }
      $msg = (New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)).ReadToEnd()
    } catch {}
  }
  if (-not $msg) { $msg = $err.Exception.Message }
  return $msg
}

function Read-AirtableTable($tableId) {
  $key = $envMap['AIRTABLE_PAT']
  if (-not $key) { throw "AIRTABLE_PAT is not set in .env (needed for -Source Airtable)." }
  $rows = @()
  $offset = $null
  do {
    $url = "https://api.airtable.com/v0/$AT_BASE/$tableId`?pageSize=100" + $(if ($offset) { "&offset=$offset" } else { "" })
    try {
      $r = Invoke-WebRequest -Uri $url -Headers @{ Authorization = "Bearer $key" } -UseBasicParsing -TimeoutSec 60
    } catch {
      $body = Read-ErrorBody $_
      if ($body -match "billing plan limit|429") {
        throw "Airtable refused the read: the monthly API quota is used up. Wait for it to reset, or export each table to CSV by hand and use -Source Csv -CsvDir <folder>.`n$body"
      }
      throw "Airtable read of $tableId failed: $body"
    }
    $page = [System.Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray()) | ConvertFrom-Json
    foreach ($rec in $page.records) {
      $h = @{}
      foreach ($p in $rec.fields.PSObject.Properties) { $h[$p.Name] = $p.Value }
      $rows += , $h
    }
    $offset = $page.offset
    Start-Sleep -Milliseconds 250   # stay well under Airtable's 5 requests/second
  } while ($offset)
  return $rows
}

function Read-CsvTable($pattern) {
  if (-not $CsvDir) { throw "-Source Csv needs -CsvDir <folder with the exported CSV files>." }
  $files = @(Get-ChildItem -Path $CsvDir -Filter *.csv | Where-Object { $_.Name -match $pattern })
  if ($files.Count -eq 0) { return $null }
  if ($files.Count -gt 1) { throw "More than one CSV in $CsvDir matches /$pattern/: $($files.Name -join ', '). Leave only one per table." }
  $rows = @()
  foreach ($rec in (Import-Csv -Path $files[0].FullName -Encoding UTF8)) {
    $h = @{}
    foreach ($p in $rec.PSObject.Properties) { $h[$p.Name] = $p.Value }
    $rows += , $h
  }
  return $rows
}

function To-IsoOrNull($v) {
  if ($v -eq $null -or "$v".Trim() -eq "") { return $null }
  $d = [DateTimeOffset]::MinValue
  if ([DateTimeOffset]::TryParse("$v", [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::AssumeUniversal, [ref]$d)) {
    return $d.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
  }
  return $null
}

# ---------- preflight: sql/98 must already be applied ----------
$pre = Invoke-SbSql -EnvMap $envMap -SqlText @"
select
  (select count(*) from information_schema.columns
    where table_name = 'dropbox_media_links' and column_name in ('last_run','batch_order')) as cols,
  (select count(*) from pg_indexes
    where tablename = 'dropbox_media_links' and indexname = 'uk_dml_marketplace_sku_ci') as idx
"@
if (-not $pre.ok) { throw "Could not query Supabase: $($pre.error)" }
if ([int]$pre.data[0].cols -ne 2 -or [int]$pre.data[0].idx -ne 1) {
  throw "sql/98_dropbox_media_links_standalone.sql has not been applied yet. Apply it first, then re-run this script."
}

# ---------- read, normalise, de-duplicate ----------
$summary = @()
$allRows = @()
foreach ($t in $targets) {
  Write-Host "=== $($t.name) ===" -ForegroundColor Cyan
  if ($Source -eq "Airtable") {
    $raw = @(Read-AirtableTable $t.table)   # @() keeps a one-row table an array
  } else {
    $raw = Read-CsvTable $t.csv
    if ($raw -eq $null) { Write-Host "  no CSV found for this table - skipped" -ForegroundColor Yellow; continue }
    $raw = @($raw)
  }

  $colSet = @{}; foreach ($c in $t.cols) { $colSet[$c] = $true }
  $meta = @{ "Supplier SKU" = 1; "Internal Model Number" = 1; "Last Run" = 1; "Batch Order" = 1; "Created Date" = 1 }
  $ignored = @{}
  $noSku = 0
  $byKey = @{}

  foreach ($f in $raw) {
    $sku = "$($f['Supplier SKU'])".Trim()
    if (-not $sku) { $noSku++; continue }
    $media = [ordered]@{}
    foreach ($c in $t.cols) {
      $v = $f[$c]
      if ($v -ne $null -and "$v".Trim() -ne "") { $media[$c] = "$v".Trim() }
    }
    foreach ($k in $f.Keys) { if (-not $colSet.ContainsKey($k) -and -not $meta.ContainsKey($k)) { $ignored[$k] = $true } }

    $order = $null
    $o = 0
    if ([int]::TryParse("$($f['Batch Order'])".Trim(), [ref]$o)) { $order = $o }
    $row = @{
      code  = $t.code; market = $t.name; sku = $sku
      model = "$($f['Internal Model Number'])".Trim()
      media = $media
      lastRun = To-IsoOrNull $f['Last Run']
      order = $order
    }
    # Same SKU twice (Airtable matched case-insensitively, so this should be
    # rare): keep the one from the latest run.
    $k = $t.code + "|" + $sku.ToLowerInvariant()
    if ($byKey.ContainsKey($k)) {
      $old = $byKey[$k]
      if (($row.lastRun -as [string]) -gt ($old.lastRun -as [string])) { $byKey[$k] = $row }
      $summary += [pscustomobject]@{ Marketplace = $t.name; Note = "duplicate SKU merged: $sku" }
    } else { $byKey[$k] = $row }
  }

  $rows = @($byKey.Values)
  $allRows += $rows
  $withLinks = @($rows | Where-Object { $_.media.Count -gt 0 }).Count
  Write-Host ("  read {0} row(s); {1} usable ({2} with at least one link); {3} skipped for a blank Supplier SKU" -f $raw.Count, $rows.Count, $withLinks, $noSku)
  if ($ignored.Count -gt 0) { Write-Host ("  columns not copied (not template link columns): " + (($ignored.Keys | Sort-Object) -join ", ")) -ForegroundColor DarkGray }
}

Write-Host ""
foreach ($s in $summary) { Write-Host "  note: $($s.Marketplace) - $($s.Note)" -ForegroundColor Yellow }
if ($allRows.Count -eq 0) { Write-Host "Nothing to migrate." -ForegroundColor Yellow; return }

if (-not $Apply) {
  Write-Host ("DRY RUN: {0} row(s) would be sent to dropbox_media_links. Re-run with -Apply to write." -f $allRows.Count) -ForegroundColor Green
  return
}

# ---------- write ----------
Write-Host "=== Writing to Supabase ===" -ForegroundColor Cyan
$inserted = @{}; $existing = @{}
$chunkSize = 100
for ($i = 0; $i -lt $allRows.Count; $i += $chunkSize) {
  $chunk = $allRows[$i..([Math]::Min($i + $chunkSize, $allRows.Count) - 1)]
  $values = $chunk | ForEach-Object {
    $json = if ($_.media.Count -gt 0) { $_.media | ConvertTo-Json -Compress } else { "{}" }
    $lr = if ($_.lastRun) { (SqlStr $_.lastRun) + "::timestamptz" } else { "NULL" }
    $bo = if ($_.order -ne $null) { "$($_.order)" } else { "NULL" }
    "(" + (SqlStr $_.code) + ", " + (SqlStr $_.sku) + ", " + (SqlStr $_.model) + ", " + (SqlStr $json) + "::jsonb, $lr, $bo)"
  }
  # An existing row keeps its links; only gaps are filled. (xmax = 0) is true
  # only for rows this statement inserted.
  $sql = @"
insert into dropbox_media_links as d
  (marketplace_code, supplier_sku, internal_model_number, media, last_run, batch_order)
values
$($values -join ",`n")
on conflict (marketplace_code, lower(supplier_sku)) do update set
  batch_order           = case when d.last_run is null then excluded.batch_order else d.batch_order end,
  last_run              = coalesce(d.last_run, excluded.last_run),
  internal_model_number = coalesce(d.internal_model_number, excluded.internal_model_number)
returning marketplace_code, (xmax = 0) as inserted;
"@
  $res = Invoke-SbSql -EnvMap $envMap -SqlText $sql
  if (-not $res.ok) { throw "Chunk starting at row $i failed (earlier chunks are already written; re-running is safe): $($res.error)" }
  foreach ($r in @($res.data)) {
    if ($r.inserted) { $inserted[$r.marketplace_code] = 1 + [int]$inserted[$r.marketplace_code] }
    else { $existing[$r.marketplace_code] = 1 + [int]$existing[$r.marketplace_code] }
  }
  Write-Host ("  {0} / {1}" -f ([Math]::Min($i + $chunkSize, $allRows.Count)), $allRows.Count)
}

Write-Host ""
Write-Host "Done." -ForegroundColor Green
foreach ($t in $targets) {
  Write-Host ("  {0,-10} inserted {1,5}   already there {2,5}" -f $t.name, [int]$inserted[$t.code], [int]$existing[$t.code])
}
$final = Invoke-SbSql -EnvMap $envMap -SqlText "select marketplace_code, count(*) as n from dropbox_media_links group by 1 order by 1"
if ($final.ok) { Write-Host "dropbox_media_links now holds:"; $final.data | ForEach-Object { Write-Host ("  {0,-10} {1}" -f $_.marketplace_code, $_.n) } }
