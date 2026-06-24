<#
.SYNOPSIS
    Tighten local permissions for Hermes secret files.
#>

[CmdletBinding()]
param(
    [switch]$Fix,
    [string[]]$Paths
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $Paths -or $Paths.Count -eq 0) {
    $Paths = @(
        (Join-Path $repoRoot '.env'),
        (Join-Path $env:LOCALAPPDATA 'hermes\config.yaml')
    )
}

$results = @()
foreach ($path in $Paths) {
    if (-not $path -or -not (Test-Path -LiteralPath $path)) {
        $results += [pscustomobject]@{ path = $path; exists = $false; fixed = $false; status = 'missing' }
        continue
    }

    $aclBefore = & icacls $path 2>$null
    $broad = ($aclBefore -match 'Everyone:' -or $aclBefore -match 'BUILTIN\\Users:.*\(F\)' -or $aclBefore -match 'BUILTIN\\Users:.*\(M\)')
    $fixed = $false

    if ($Fix) {
        & icacls $path /inheritance:r /grant:r "$env:USERNAME:(R,W)" /remove:g Everyone "BUILTIN\Users" 2>$null | Out-Null
        $fixed = $true
    }

    $aclAfter = & icacls $path 2>$null
    $results += [pscustomobject]@{
        path = $path
        exists = $true
        broadAccessDetected = [bool]$broad
        fixed = $fixed
        status = if ($Fix) { 'fixed_or_verified' } elseif ($broad) { 'needs_fix' } else { 'ok' }
        acl = ($aclAfter -join '\n')
    }
}

$results | ConvertTo-Json -Depth 4
if (($results | Where-Object { $_.status -eq 'needs_fix' }).Count -gt 0) { exit 1 }
