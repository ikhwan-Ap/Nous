<#
.SYNOPSIS
    Shared bounded audit writer for Nous maintenance scripts.

.DESCRIPTION
    Routes script events through architecture/src/cli/audit-event-write.ts so the ONE
    canonical audit source stays the project-scoped ledger and audit/ledger.jsonl stays
    a projection. Appending to the aggregate directly loses the event on the next
    refreshAuditAggregate rebuild.

    The event is passed over stdin, so no summary or payload value reaches a command
    line or the process table.
#>

function Resolve-NousProjectSlug {
    <#
    .SYNOPSIS
        Resolve the project slug from trusted context only: an explicit validated
        parameter, then NOUS_PROJECT_SLUG. Never guessed from a path.
    #>
    param([string]$ProjectSlug)

    $slug = $ProjectSlug
    if (-not $slug) { $slug = $env:NOUS_PROJECT_SLUG }
    if (-not $slug) { return $null }

    $slug = $slug.Trim().ToLowerInvariant()
    if ($slug -ne '_nous' -and $slug -notmatch '^[a-z0-9][a-z0-9_-]{1,63}$') {
        throw "Invalid -ProjectSlug '$slug': must match ^[a-z0-9][a-z0-9_-]{1,63}$"
    }
    return $slug
}

function Write-NousAuditEvent {
    <#
    .SYNOPSIS
        Write one bounded audit event to the canonical project-scoped ledger.
    #>
    param(
        [Parameter(Mandatory)][string]$RepoRoot,
        [Parameter(Mandatory)][string]$Source,
        [Parameter(Mandatory)][string]$EventType,
        [Parameter(Mandatory)][ValidateSet('low', 'medium', 'high', 'critical')][string]$Severity,
        [Parameter(Mandatory)][string]$Summary,
        [hashtable]$Payload = @{},
        [string]$ProjectSlug
    )

    $event = [ordered]@{
        source    = $Source
        eventType = $EventType
        severity  = $Severity
        summary   = $Summary
        payload   = $Payload
    }
    $slug = Resolve-NousProjectSlug -ProjectSlug $ProjectSlug
    if ($slug) { $event.projectSlug = $slug }

    $cli = Join-Path $RepoRoot 'architecture\src\cli\audit-event-write.ts'
    $json = $event | ConvertTo-Json -Depth 6 -Compress

    # The CLI reports its own bounded rejection reason on stderr; surface a failure
    # rather than pretending the event was recorded.
    $json | & npx --no tsx $cli
    if ($LASTEXITCODE -ne 0) {
        throw "Audit event rejected (exit $LASTEXITCODE); see AUDIT_EVENT_REJECTED above."
    }
}
