<#
.SYNOPSIS
    Local PostgreSQL backup for Hermes development database.

.DESCRIPTION
    Reads HERMES_DATABASE_URL (or -DatabaseUrl), runs pg_dump into
    backups/postgresql/, prunes old dumps, and appends an event to
    audit/ledger.jsonl. Designed to run on the local workstation; production
    deploys are handled by skills/devops/deploy-hermes.

.PARAMETER DatabaseUrl
    Override the connection string. Falls back to $env:HERMES_DATABASE_URL.

.PARAMETER RetentionDays
    Delete dumps older than this many days. Default 7.

.PARAMETER OutputDir
    Backup destination. Default backups/postgresql under repo root.

.EXAMPLE
    pwsh -File scripts/db-backup.ps1

.EXAMPLE
    pwsh -File scripts/db-backup.ps1 -RetentionDays 14
#>

[CmdletBinding()]
param(
    [string]$DatabaseUrl = $env:HERMES_DATABASE_URL,
    [int]$RetentionDays = 7,
    [string]$OutputDir
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $OutputDir) { $OutputDir = Join-Path $repoRoot 'backups\postgresql' }
$auditFile = Join-Path $repoRoot 'audit\ledger.jsonl'
$auditDir = Split-Path -Parent $auditFile

function Write-Audit {
    param(
        [string]$Severity,
        [string]$Summary,
        [hashtable]$Payload
    )
    if (-not (Test-Path -LiteralPath $auditDir)) {
        New-Item -ItemType Directory -Force -Path $auditDir | Out-Null
    }
    $entry = [ordered]@{
        ts        = (Get-Date).ToUniversalTime().ToString("o")
        source    = "scripts/db-backup.ps1"
        eventType = "backup"
        severity  = $Severity
        summary   = $Summary
        payload   = $Payload
    }
    Add-Content -LiteralPath $auditFile -Value ($entry | ConvertTo-Json -Compress)
}

function Parse-DatabaseUrl {
    param([string]$Url)
    if (-not $Url) { throw "HERMES_DATABASE_URL is empty. Pass -DatabaseUrl or set the environment variable." }
    $uri = [Uri]$Url
    if ($uri.Scheme -ne 'postgresql' -and $uri.Scheme -ne 'postgres') {
        throw "Expected postgres URL, got '$($uri.Scheme)'"
    }
    $userInfo = $uri.UserInfo
    $userName = $userInfo
    $password = ''
    if ($userInfo.Contains(':')) {
        $userName, $password = $userInfo.Split(':', 2)
    }
    return [pscustomobject]@{
        Host     = $uri.Host
        Port     = if ($uri.Port -gt 0) { $uri.Port } else { 5432 }
        Database = $uri.AbsolutePath.TrimStart('/')
        User     = [Uri]::UnescapeDataString($userName)
        Password = [Uri]::UnescapeDataString($password)
    }
}

try {
    if (-not (Test-Path -LiteralPath $OutputDir)) {
        New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
    }

    $conn = Parse-DatabaseUrl -Url $DatabaseUrl
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $dumpFile = Join-Path $OutputDir ("{0}-{1}.sql" -f $conn.Database, $stamp)

    $pgDump = (Get-Command pg_dump -ErrorAction SilentlyContinue)
    if (-not $pgDump) {
        throw "pg_dump not found in PATH. Install PostgreSQL client tools."
    }

    $env:PGPASSWORD = $conn.Password
    try {
        & pg_dump --host $conn.Host --port $conn.Port --username $conn.User --dbname $conn.Database --no-owner --no-privileges --file $dumpFile
        if ($LASTEXITCODE -ne 0) { throw "pg_dump exited with code $LASTEXITCODE" }
    } finally {
        Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    }

    $size = (Get-Item -LiteralPath $dumpFile).Length
    if ($size -le 0) { throw "pg_dump produced an empty file: $dumpFile" }

    $cutoff = (Get-Date).AddDays(-$RetentionDays)
    $pruned = @()
    Get-ChildItem -LiteralPath $OutputDir -File -Filter '*.sql' |
        Where-Object { $_.LastWriteTime -lt $cutoff } |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force; $pruned += $_.Name }

    Write-Audit -Severity 'low' -Summary "pg_dump ok" -Payload @{
        database     = $conn.Database
        host         = $conn.Host
        file         = $dumpFile
        sizeBytes    = $size
        prunedCount  = $pruned.Count
        retentionDays = $RetentionDays
    }

    Write-Output ("OK {0} ({1} bytes, pruned {2})" -f $dumpFile, $size, $pruned.Count)
}
catch {
    $message = $_.Exception.Message
    Write-Audit -Severity 'high' -Summary "pg_dump failed: $message" -Payload @{
        databaseUrl = ($DatabaseUrl -replace ':[^:@]+@', ':***@')
    }
    Write-Error $message
    exit 1
}
