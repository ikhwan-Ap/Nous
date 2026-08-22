<#
.SYNOPSIS
    Rotate Nous local logs.
#>

[CmdletBinding()]
param(
    [int]$MaxSizeMb = 5,
    [int]$BackupCount = 3,
    [string]$ProjectSlug
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'audit-event.ps1')
$maxBytes = $MaxSizeMb * 1MB
# audit/ledger.jsonl is deliberately not rotated: it is a projection rebuilt from the
# project-scoped ledgers, so rotating it only archives a copy that the next
# refreshAuditAggregate immediately regrows. Project-scoped ledger retention is owned
# by the lifecycle retention lane, not by log rotation.
$targets = @(
    (Join-Path $repoRoot 'nous-server.log'),
    (Join-Path $repoRoot 'cloudflared.out'),
    (Join-Path $repoRoot 'cloudflared.err')
)

function Rotate-File {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    $item = Get-Item -LiteralPath $Path
    if ($item.Length -lt $maxBytes) { return $false }
    for ($i = $BackupCount; $i -ge 1; $i--) {
        $src = "$Path.$i"
        $dst = "$Path." + ($i + 1)
        if ($i -eq $BackupCount -and (Test-Path -LiteralPath $src)) { Remove-Item -LiteralPath $src -Force }
        elseif (Test-Path -LiteralPath $src) { Move-Item -LiteralPath $src -Destination $dst -Force }
    }
    Move-Item -LiteralPath $Path -Destination "$Path.1" -Force
    New-Item -ItemType File -Path $Path -Force | Out-Null
    return $true
}

$rotated = @()
foreach ($target in $targets) {
    if (Rotate-File -Path $target) { $rotated += $target }
}

Write-NousAuditEvent -RepoRoot $repoRoot -ProjectSlug $ProjectSlug `
    -Source 'scripts/rotate-logs.ps1' -EventType 'log_rotation' -Severity 'low' `
    -Summary "rotated $($rotated.Count) file(s)" `
    -Payload @{ maxSizeMb = $MaxSizeMb; backupCount = $BackupCount; rotatedCount = $rotated.Count }

Write-Output ("OK rotated {0} file(s)" -f $rotated.Count)
