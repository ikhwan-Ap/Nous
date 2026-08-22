<#
.SYNOPSIS
    Copy local Nous backups to an off-machine target.
#>

[CmdletBinding()]
param(
    [string]$Target = $env:NOUS_OFFSITE_BACKUP_TARGET,
    [string]$Source,
    [switch]$DryRun,
    [string]$ProjectSlug
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $Source) { $Source = Join-Path $repoRoot 'backups' }
. (Join-Path $PSScriptRoot 'audit-event.ps1')

function Add-AuditEvent {
    param([string]$Severity, [string]$Summary, [hashtable]$Payload)
    Write-NousAuditEvent -RepoRoot $repoRoot -ProjectSlug $ProjectSlug `
        -Source 'scripts/off-machine-backup.ps1' -EventType 'backup_offsite' `
        -Severity $Severity -Summary $Summary -Payload $Payload
}

# An off-machine target can be a UNC/cloud location carrying host or credential detail,
# so only the bounded leaf name is persisted; the operator still sees full paths on stdout.
$sourceLabel = Split-Path -Leaf $Source
$targetLabel = if ($Target) { Split-Path -Leaf $Target } else { '' }

if (-not $Target) {
    Add-AuditEvent -Severity 'medium' -Summary 'off-machine backup target not configured' -Payload @{ source = $sourceLabel }
    Write-Error 'NOUS_OFFSITE_BACKUP_TARGET is not set. PM must select NAS/S3/cloud target first.'
    exit 1
}

if (-not (Test-Path -LiteralPath $Source)) {
    Add-AuditEvent -Severity 'high' -Summary 'off-machine backup source missing' -Payload @{ source = $sourceLabel; target = $targetLabel }
    Write-Error "Backup source missing: $Source"
    exit 1
}

if ($DryRun) {
    $files = Get-ChildItem -LiteralPath $Source -Recurse -File | Select-Object -ExpandProperty FullName
    Add-AuditEvent -Severity 'low' -Summary 'off-machine backup dry-run' -Payload @{ source = $sourceLabel; target = $targetLabel; fileCount = $files.Count }
    $files
    exit 0
}

if (-not (Test-Path -LiteralPath $Target)) { New-Item -ItemType Directory -Force -Path $Target | Out-Null }
robocopy $Source $Target /MIR /R:2 /W:3 /NFL /NDL /NP
$code = $LASTEXITCODE
if ($code -gt 7) {
    Add-AuditEvent -Severity 'high' -Summary "off-machine backup failed: robocopy $code" -Payload @{ source = $sourceLabel; target = $targetLabel; exitCode = $code }
    exit $code
}

Add-AuditEvent -Severity 'low' -Summary 'off-machine backup completed' -Payload @{ source = $sourceLabel; target = $targetLabel; exitCode = $code }
Write-Output "OK copied $Source to $Target"
