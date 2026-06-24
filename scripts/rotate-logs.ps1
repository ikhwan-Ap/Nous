<#
.SYNOPSIS
    Rotate Hermes local logs and archive old audit ledger snapshots.
#>

[CmdletBinding()]
param(
    [int]$MaxSizeMb = 5,
    [int]$BackupCount = 3
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$maxBytes = $MaxSizeMb * 1MB
$targets = @(
    (Join-Path $repoRoot 'hermes-server.log'),
    (Join-Path $repoRoot 'cloudflared.out'),
    (Join-Path $repoRoot 'cloudflared.err'),
    (Join-Path $repoRoot 'audit\ledger.jsonl')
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

$auditFile = Join-Path $repoRoot 'audit\ledger.jsonl'
$auditDir = Split-Path -Parent $auditFile
if (-not (Test-Path -LiteralPath $auditDir)) { New-Item -ItemType Directory -Force -Path $auditDir | Out-Null }
$event = [ordered]@{
    ts = (Get-Date).ToUniversalTime().ToString('o')
    source = 'scripts/rotate-logs.ps1'
    eventType = 'log_rotation'
    severity = 'low'
    summary = "rotated $($rotated.Count) file(s)"
    payload = @{ maxSizeMb = $MaxSizeMb; backupCount = $BackupCount; rotated = $rotated }
}
Add-Content -LiteralPath $auditFile -Value ($event | ConvertTo-Json -Compress)
Write-Output ($event | ConvertTo-Json -Depth 4)
