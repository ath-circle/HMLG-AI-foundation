# =============================================================
# lib_supabase.ps1 · Management API 连接与 SQL 转义辅助函数
# =============================================================

function Get-SbEnv {
  param([string]$EnvPath = "$PSScriptRoot\..\.env")
  $map = @{}
  foreach ($l in (Get-Content $EnvPath | Where-Object { $_ -match '=' -and $_ -notmatch '^\s*#' })) {
    $k, $v = $l -split '=', 2
    $map[$k.Trim()] = $v.Trim()
  }
  return $map
}

function Invoke-SbSql {
  param([string]$SqlText, [hashtable]$EnvMap)
  $h = New-Object 'System.Collections.Hashtable'
  $h.Add('query', $SqlText)
  $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes(($h | ConvertTo-Json -Compress))
  $ref = $EnvMap['PROJECT_REF']; $token = $EnvMap['ACCESS_TOKEN']
  try {
    # ★ 不用 Invoke-RestMethod：Windows PowerShell 5.1 对没有显式声明 charset 的
    #   "application/json" 响应会用错误的编码解码（实测退化成 Latin-1），
    #   把正确的 UTF-8 多字节字符（中文、• 等）拆成单字节乱码。
    #   Supabase Management API 返回的 Content-Type 恰好不带 charset，正中这个坑。
    #   改用 Invoke-WebRequest 拿原始字节，自己按 UTF8 解码后再解析 JSON。
    $webResp = Invoke-WebRequest -UseBasicParsing -Uri "https://api.supabase.com/v1/projects/$ref/database/query" -Method Post `
      -Headers @{ Authorization = "Bearer $token" } -ContentType "application/json; charset=utf-8" -Body $bodyBytes `
      -TimeoutSec 120
    $rawText = [System.Text.Encoding]::UTF8.GetString($webResp.RawContentStream.ToArray())
    $data = if ($rawText) { $rawText | ConvertFrom-Json } else { $null }
    return @{ ok = $true; data = $data }
  } catch {
    $msg = $null
    if ($_.Exception.Response) {
      try {
        $stream = $_.Exception.Response.GetResponseStream()
        # ★ 必须先 seek 回 0：PowerShell 在抛异常前已经读过一次这个流，
        #   不重置位置的话 ReadToEnd() 只会拿到空串，真正的 Postgres 报错
        #   （列名写错、约束违反、NOT NULL 之类）就被吞成一句无用的
        #   "The remote server returned an error: (400) Bad Request."
        if ($stream.CanSeek) { $stream.Position = 0 }
        $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)
        $msg = $reader.ReadToEnd()
      } catch {}
    }
    if (-not $msg) { $msg = $_.Exception.Message }
    return @{ ok = $false; error = $msg }
  }
}

# SQL 字符串字面量：null/空 -> NULL；否则单引号转义并包裹
function SqlStr {
  param($Value)
  if ($Value -eq $null) { return "NULL" }
  $s = "$Value"
  if ($s -eq "") { return "NULL" }
  $escaped = $s.Replace("'", "''")
  return "'$escaped'"
}

# SQL 数值字面量：解析失败则 NULL
function SqlNum {
  param($Value)
  if ($Value -eq $null) { return "NULL" }
  $s = "$Value".Trim()
  if ($s -eq "") { return "NULL" }
  $m = [regex]::Match($s, '-?[\d]+\.?[\d]*')
  if (-not $m.Success) { return "NULL" }
  return $m.Value
}

# text[] 字面量，来自 PowerShell 字符串数组
function SqlTextArray {
  param([string[]]$Values)
  if (-not $Values -or $Values.Count -eq 0) { return "'{}'" }
  $parts = $Values | Where-Object { $_ } | ForEach-Object {
    '"' + ($_.Replace('\', '\\').Replace('"', '\"')) + '"'
  }
  return "'{" + ($parts -join ",") + "}'"
}
