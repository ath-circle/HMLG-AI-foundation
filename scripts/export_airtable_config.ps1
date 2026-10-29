# =============================================================
# export_airtable_config.ps1
#
# Disaster-recovery snapshot: everything in the Prompt Manager Airtable
# base that is *configuration*, not operational data - dumped to JSON
# under airtable-backup/ and meant to be committed to git. Re-run this
# after any change to Prompt Manager content or to the base's structure
# (new field, new select choice, renamed field, etc.) so the committed
# snapshot doesn't go stale.
#
# What this captures and why:
#   schema.json           - every table/field/type/select-choice-list in
#                            the base (Metadata API). This is the only
#                            record of the base's *structure* anywhere -
#                            it is not derivable from Supabase or from the
#                            code. Recreating a deleted base from this
#                            file is still manual (Airtable has no "create
#                            from this JSON" import), but every field,
#                            type and choice list is spelled out so
#                            nothing has to be reconstructed from memory.
#   prompt-manager.json    - every row of Prompt Manager, full fidelity:
#                            System Prompt / User Template / Output Schema
#                            / Validation Rules / Model choices / Scope
#                            links for every marketplace, published or
#                            still a draft. This is the actual product -
#                            losing it is not "data" in the
#                            re-import-from-ERP sense, it is the
#                            irreplaceable work.
#   taxonomy-fields.json / fact-fields.json / attribute-fields.json -
#                            the three reference/picker tables. Taxonomy
#                            Fields can technically be rebuilt from
#                            Supabase by re-running setup_18_push_
#                            taxonomy.ps1; Fact Fields and Attribute
#                            Fields cannot - nothing regenerates them, they
#                            are hand-maintained, so they are snapshotted
#                            here the same as everything else.
#
# Deliberately NOT captured (this project's own operational data, same
# category as the product catalog - fine to lose per the standing
# decision that ERP re-import covers data loss): Batches, Generation
# Items, Marketplace Collection Names.
#
# IMPORTANT caveat this script cannot paper over: recreating the base
# from scratch gives every table and field a NEW id. This project's own
# code (supabase/functions/*/index.ts) hardcodes the CURRENT ids (base
# app22cYroH3sMU0e7, table ids like tbl4mFSMBApAyUI5x, field ids like
# fldR88m663I8SIvk6, ...). After a real rebuild, grep the codebase for
# "fld"/"tbl"/"app22cYroH3sMU0e7" and update every one to the new id -
# this snapshot tells you what each field is *for*, not what its new id
# will be.
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv
$AT_KEY = $envMap['AIRTABLE_PAT']
$BASE   = "appMOLYk1wSEpox1n"
$OUT    = "$PSScriptRoot\..\airtable-backup"
New-Item -ItemType Directory -Force -Path $OUT | Out-Null

function AT($method, $url) {
  $r = Invoke-WebRequest -Uri $url -Method $method -Headers @{ Authorization = "Bearer $AT_KEY" } -UseBasicParsing -TimeoutSec 60
  return ([System.Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray()) | ConvertFrom-Json)
}

function Save-Json($obj, $name) {
  $path = "$OUT\$name"
  $json = $obj | ConvertTo-Json -Depth 30
  # Out-File/-Encoding utf8 in Windows PowerShell 5.1 writes a BOM, which a
  # strict JSON.parse (Node, browsers) chokes on - write plain UTF-8 instead.
  [System.IO.File]::WriteAllText($path, $json, (New-Object System.Text.UTF8Encoding $false))
  Write-Host "  wrote $name"
}

Write-Host "=== Base schema ===" -ForegroundColor Cyan
$schema = AT GET "https://api.airtable.com/v0/meta/bases/$BASE/tables"
Save-Json $schema.tables "schema.json"

function Dump-Table($tableId, $fileName) {
  $all = @()
  $offset = $null
  do {
    $url = "https://api.airtable.com/v0/$BASE/$tableId`?pageSize=100" + $(if ($offset) { "&offset=$offset" } else { "" })
    $page = AT GET $url
    $all += $page.records
    $offset = $page.offset
  } while ($offset)
  Save-Json $all $fileName
  Write-Host "  $($all.Count) record(s)"
}

Write-Host ""
Write-Host "=== Prompt Manager (full content - the actual configuration) ===" -ForegroundColor Cyan
Dump-Table "tbl4mFSMBApAyUI5x" "prompt-manager.json"

Write-Host ""
Write-Host "=== Reference/picker tables ===" -ForegroundColor Cyan
Dump-Table "tblGVQDlNrOY72evt" "taxonomy-fields.json"
Dump-Table "tblDgRj7l4FfFh31G" "fact-fields.json"
Dump-Table "tblA5TS4WcnDQZsi1" "attribute-fields.json"

Write-Host ""
# the prompt rows kept in Supabase (sql/121): prompt_rows and the reference lists
Write-Host "=== Prompt rows in Supabase ===" -ForegroundColor Cyan
python "$PSScriptRoot\export_prompt_rows.py"

Write-Host "Done. Commit airtable-backup/ to git." -ForegroundColor Green
