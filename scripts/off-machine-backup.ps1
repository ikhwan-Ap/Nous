<#
.SYNOPSIS
    Copy local Hermes backups to an off-machine target.
#>

[CmdletBinding()]
param(
    [string]$Target = $env:HERMES_OFFSITE_BACKUP_TARGET,
    [string]$Source,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $Source) { $Source = Join-Path $repoRoot 'backups' }
$auditFile = Join-Path $repoRoot 'audit\ledger.jsonl'

function Add-AuditEvent {
    param([string]$Severity, [string]$Summary, [hashtable]$Payload)
    $dir = Split-Path -Parent $auditFile
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $event = [ordered]@{
        ts = (Get-Date).ToUniversalTime().ToString('o')
        source = 'scripts/off-machine-backup.ps1'
        eventType = 'backup_offsite'
        severity = $Severity
        summary = $Summary
        payload = $Payload
    }
    Add-Content -LiteralPath $auditFile -Value ($event | ConvertTo-Json -Compress)
}

if (-not $Target) {
    Add-AuditEvent -Severity 'medium' -Summary 'off-machine backup target not configured' -Payload @{ source = $Source }
    Write-Error 'HERMES_OFFSITE_BACKUP_TARGET is not set. PM must select NAS/S3/cloud target first.'
    exit 1
}

if (-not (Test-Path -LiteralPath $Source)) {
    Add-AuditEvent -Severity 'high' -Summary 'off-machine backup source missing' -Payload @{ source = $Source; target = $Target }
    Write-Error "Backup source missing: $Source"
    exit 1
}

if ($DryRun) {
    $files = Get-ChildItem -LiteralPath $Source -Recurse -File | Select-Object -ExpandProperty FullName
    Add-AuditEvent -Severity 'low' -Summary 'off-machine backup dry-run' -Payload @{ source = $Source; target = $Target; fileCount = $files.Count }
    $files
    exit 0
}

if (-not (Test-Path -LiteralPath $Target)) { New-Item -ItemType Directory -Force -Path $Target | Out-Null }
robocopy $Source $Target /MIR /R:2 /W:3 /NFL /NDL /NP
$code = $LASTEXITCODE
if ($code -gt 7) {
    Add-AuditEvent -Severity 'high' -Summary "off-machine backup failed: robocopy $code" -Payload @{ source = $Source; target = $Target; exitCode = $code }
    exit $code
}

Add-AuditEvent -Severity 'low' -Summary 'off-machine backup completed' -Payload @{ source = $Source; target = $Target; exitCode = $code }
Write-Output "OK copied $Source to $Target"
