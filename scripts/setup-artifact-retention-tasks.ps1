#Requires -RunAsAdministrator
<#
.SYNOPSIS
    Register Windows Task Scheduler entries for Hermes artifact retention.
.DESCRIPTION
    Creates two scheduled tasks:
    1. Daily dry-run at 03:00 — reports stale artifacts without deleting
    2. Weekly delete on Sunday 04:00 — removes expired artifact payloads (metadata preserved)
.NOTES
    Run as Administrator. Requires PowerShell 5.1+.
    Tasks run under the current user context.
#>

$ErrorActionPreference = 'Stop'
$hermesRoot = 'd:\App\laragon\www\JS-Project\hermes'
$dailyScript = Join-Path $hermesRoot 'scripts\artifact-retention-daily.bat'
$weeklyScript = Join-Path $hermesRoot 'scripts\artifact-retention-weekly.bat'

# Verify scripts exist
foreach ($s in @($dailyScript, $weeklyScript)) {
    if (-not (Test-Path $s)) {
        Write-Error "Missing script: $s"
        exit 1
    }
}

# --- Task 1: Daily dry-run at 03:00 ---
$taskName1 = 'Hermes_Artifact_Retention_Daily'
$existing1 = Get-ScheduledTask -TaskName $taskName1 -ErrorAction SilentlyContinue
if ($existing1) {
    Write-Host "Removing existing task: $taskName1"
    Unregister-ScheduledTask -TaskName $taskName1 -Confirm:$false
}

$action1 = New-ScheduledTaskAction -Execute $dailyScript -WorkingDirectory $hermesRoot
$trigger1 = New-ScheduledTaskTrigger -Daily -At '03:00'
$settings1 = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RunOnlyIfNetworkAvailable:$false `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 30)

Register-ScheduledTask `
    -TaskName $taskName1 `
    -Action $action1 `
    -Trigger $trigger1 `
    -Settings $settings1 `
    -Description 'Hermes artifact retention daily dry-run (03:00)' `
    | Out-Null
Write-Host "Created: $taskName1 (daily 03:00)"

# --- Task 2: Weekly delete on Sunday 04:00 ---
$taskName2 = 'Hermes_Artifact_Retention_Weekly'
$existing2 = Get-ScheduledTask -TaskName $taskName2 -ErrorAction SilentlyContinue
if ($existing2) {
    Write-Host "Removing existing task: $taskName2"
    Unregister-ScheduledTask -TaskName $taskName2 -Confirm:$false
}

$action2 = New-ScheduledTaskAction -Execute $weeklyScript -WorkingDirectory $hermesRoot
$trigger2 = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At '04:00'
$settings2 = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RunOnlyIfNetworkAvailable:$false `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 60)

Register-ScheduledTask `
    -TaskName $taskName2 `
    -Action $action2 `
    -Trigger $trigger2 `
    -Settings $settings2 `
    -Description 'Hermes artifact retention weekly delete (Sunday 04:00)' `
    | Out-Null
Write-Host "Created: $taskName2 (weekly Sunday 04:00)"

Write-Host ''
Write-Host '=== Scheduled Tasks Registered ==='
Write-Host "  Daily dry-run:  03:00 every day"
Write-Host "  Weekly delete:  04:00 every Sunday"
Write-Host ''
Write-Host 'Manage via: taskschd.msc or:'
Write-Host "  Get-ScheduledTask -TaskName 'Hermes_Artifact_Retention_*'"
Write-Host "  Unregister-ScheduledTask -TaskName '$taskName1' -Confirm:`$false"
Write-Host "  Unregister-ScheduledTask -TaskName '$taskName2' -Confirm:`$false"