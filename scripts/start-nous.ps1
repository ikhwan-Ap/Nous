<#
.SYNOPSIS
Start (or reuse) the three local pieces a Nous desktop window needs, in order.

.DESCRIPTION
DEVELOPER LAUNCHER RUN FROM A CHECKOUT. NOT A PACKAGED PRODUCT INSTALLER.
`src-tauri/tauri.conf.json` still carries `"bundle": {"active": false}`, and the
master plan (#597) records that the packaged binary does not start or reuse the
lifecycle service or PostgreSQL at all. This script does that reuse from the
outside, for a developer working in this repository. Nothing here makes Nous an
installable application, and running it proves nothing about packaged startup.

What it does, in this order, because the order is load-bearing:

  1. PostgreSQL — reuse the cluster already listening, or start the EXISTING
     data directory named by NOUS_PG_DATA_DIR. This script itself never runs
     initdb, never deletes a data directory, and never applies a migration. A
     stale postmaster.pid left by a crash is normal; PostgreSQL recovers from
     it on its own and this script treats it as nothing special.
  2. Lifecycle service — reuse the service already on NOUS_V2_PORT, or start
     `architecture/src/server.ts`, which publishes
     %LOCALAPPDATA%\nous\host-endpoint.json.
  3. Desktop window — `cargo run --bin nous-host` from `src-tauri`.

The service mints a NEW bearer token on every start and writes it into the
handoff file; the Rust host re-reads that file on each call. A window launched
against a stale token has every read refused. So step 3 waits for a handoff
that is demonstrably fresh (different token than before, and a real 200 from
`GET /api/project` with it) rather than for a fixed number of seconds.

Data safety, stated precisely, because the distinction matters:

  * THIS SCRIPT uses only `pg_ctl start`, plus `pg_ctl stop` for a cluster this
    invocation started. It does not call `scripts/acceptance/local-pg.ts`,
    whose `stop` deletes the data directory.
  * THE SERVICE IT STARTS DOES WRITE SCHEMA. `architecture/src/server.ts`, on
    every listen, runs `ensureNousEventsTable` (CREATE TABLE plus ADD COLUMN IF
    NOT EXISTS and an ALTER COLUMN TYPE on `nous_events`), `ensureBrowserSelectionsTable`,
    `ensureBrowserTasksTable`, and a 7-day `cleanupOldSelections` DELETE. That
    is the service's normal startup behaviour, not something this launcher adds
    — but it means NOUS_DATABASE_URL is modified by starting Nous at all.

So: point NOUS_DATABASE_URL at a database you intend Nous to own. Do not aim
this launcher at an unrelated database you want left byte-identical.

Secrets: the handoff token is read into memory and sent as an Authorization
header. It is never printed, logged, or written anywhere.

.PARAMETER NoWindow
Bring up and verify the dependencies, print their state, and exit without
launching the desktop window. Useful for checking the launcher itself.

.PARAMETER KeepService
Leave the service (and any PostgreSQL it depends on) running after the window
exits. By default, dependencies this invocation started are stopped again. A
service or cluster that was ALREADY running is never stopped.

.PARAMETER PgBin
Override the PostgreSQL bin directory (otherwise NOUS_PG_BIN, then the standard
install locations). Point it somewhere bogus to exercise the refusal path.

.EXAMPLE
scripts\start-nous.cmd
#>
[CmdletBinding()]
param(
  [switch]$NoWindow,
  [switch]$KeepService,
  [string]$PgBin
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repo = Split-Path -Parent $PSScriptRoot
$startedAt = Get-Date
$startedPostgres = $false
$startedService = $false
$serviceWasReused = $false
$servicePid = 0
$pgCtl = ''
$pgDataDir = ''

function Say([string]$text) { Write-Host "[nous] $text" }

function Stop-StartedService([switch]$OnFailure) {
  if (-not $script:startedService -or $script:servicePid -eq 0) { return }
  if ($KeepService -and -not $OnFailure) { return }
  # PowerShell 5.1 does not turn a native nonzero exit into a catchable error,
  # so try/catch around taskkill cannot detect failure. Re-verify the pid is
  # gone afterward and say so plainly if it is not — Windows can recycle a pid,
  # so this is also the check that stops a killed-and-reassigned pid from ever
  # being reported as "stopped" when it silently was not.
  Say "service         stopping the service tree this launcher started (root pid $script:servicePid)"
  & taskkill.exe /PID $script:servicePid /T /F *> $null
  Start-Sleep -Milliseconds 300
  if (Get-Process -Id $script:servicePid -ErrorAction SilentlyContinue) {
    Say "service         WARNING: pid $script:servicePid did not stop; it may still be running. Stop it yourself if needed."
    return
  }
  $script:startedService = $false
}

function Stop-StartedPostgres([switch]$OnFailure) {
  if (-not $script:startedPostgres -or -not $script:pgCtl -or -not $script:pgDataDir) { return }
  if ($KeepService -and -not $OnFailure) { return }
  # If a service was already running before this launcher, it may depend on the
  # database we just restored; never pull that dependency out from under it.
  if ($script:serviceWasReused) {
    Say 'postgresql      left running because a pre-existing service may depend on it'
    return
  }
  Say 'postgresql      stopping the existing cluster this launcher started'
  & $script:pgCtl -D $script:pgDataDir -m fast -w stop *> $null
  if ($LASTEXITCODE -ne 0) {
    Say "postgresql      WARNING: pg_ctl stop exited $LASTEXITCODE; the cluster at $script:pgDataDir may still be running. Check it yourself."
    return
  }
  $script:startedPostgres = $false
}

# One refusal shape: say what is wrong and what the human can do about it, then
# roll back only processes this invocation created. Data is never removed.
function Refuse([string]$problem, [string]$action) {
  Write-Host ''
  Write-Host "[nous] CANNOT START: $problem" -ForegroundColor Red
  Write-Host "[nous] What to do:    $action" -ForegroundColor Yellow
  Write-Host ''
  Stop-StartedService -OnFailure
  Stop-StartedPostgres -OnFailure
  exit 1
}

# ---------------------------------------------------------------- configuration

# .env is the single place these live; the service reads the same file through
# dotenv, so reading it here keeps the launcher and the service in agreement.
function Read-DotEnv([string]$path) {
  $values = @{}
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $values }
  foreach ($line in Get-Content -LiteralPath $path) {
    $trimmed = $line.Trim()
    if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
    $split = $trimmed.IndexOf('=')
    if ($split -lt 1) { continue }
    $key = $trimmed.Substring(0, $split).Trim()
    $value = $trimmed.Substring($split + 1).Trim()
    if ($value.Length -ge 2 -and (($value[0] -eq '"' -and $value[-1] -eq '"') -or ($value[0] -eq "'" -and $value[-1] -eq "'"))) {
      $value = $value.Substring(1, $value.Length - 2)
    }
    $values[$key] = $value
  }
  return $values
}

$envPath = Join-Path $repo '.env'
if (-not (Test-Path -LiteralPath $envPath -PathType Leaf)) {
  Refuse "no .env in $repo, so the database URL, service port and cluster directory are unknown." `
         'Create .env in the primary checkout with NOUS_DATABASE_URL, NOUS_V2_PORT and NOUS_PG_DATA_DIR.'
}
$dotenv = Read-DotEnv $envPath

function Setting([string]$key, [string]$fallback) {
  $live = [Environment]::GetEnvironmentVariable($key)
  if ($live -and $live.Trim()) { return $live.Trim() }
  if ($dotenv.ContainsKey($key) -and $dotenv[$key].Trim()) { return $dotenv[$key].Trim() }
  return $fallback
}

$serviceBind = Setting 'NOUS_V2_BIND' '127.0.0.1'
$servicePortText = Setting 'NOUS_V2_PORT' '4500'
$servicePort = 0
if (-not [int]::TryParse($servicePortText, [ref]$servicePort) -or $servicePort -lt 1 -or $servicePort -gt 65535) {
  Refuse "NOUS_V2_PORT '$servicePortText' is not a valid TCP port." `
         'Set NOUS_V2_PORT in .env to a whole number from 1 through 65535.'
}
$script:pgDataDir = Setting 'NOUS_PG_DATA_DIR' ''
if (-not $pgDataDir) {
  Refuse 'NOUS_PG_DATA_DIR is not set, so the preserved cluster cannot be identified.' `
         'Set NOUS_PG_DATA_DIR in .env to the existing PostgreSQL cluster directory.'
}
$pgVersionPath = Join-Path $pgDataDir 'PG_VERSION'
if (-not (Test-Path -LiteralPath $pgVersionPath -PathType Leaf)) {
  Refuse "'$pgDataDir' is not an initialised PostgreSQL data directory (no PG_VERSION), and this launcher never runs initdb." `
         'Point NOUS_PG_DATA_DIR at the existing cluster directory. Do not create or replace it through this launcher.'
}
$clusterVersion = (Get-Content -LiteralPath $pgVersionPath -Raw).Trim()
if ($clusterVersion -notmatch '^\d+$') {
  Refuse "'$pgVersionPath' does not contain a valid PostgreSQL major version." `
         'Inspect the existing cluster directory and correct NOUS_PG_DATA_DIR; this launcher will not modify it.'
}

# The cluster's host and port come from the URL the service will actually use,
# so the launcher can never start one cluster while the service talks to another.
$databaseUrl = Setting 'NOUS_DATABASE_URL' ''
if (-not $databaseUrl) {
  Refuse 'NOUS_DATABASE_URL is not set, so the cluster to reuse cannot be identified.' `
         'Set NOUS_DATABASE_URL in .env (for example postgresql://user@127.0.0.1:55433/nous_acceptance).'
}
try { $parsedUrl = [uri]$databaseUrl } catch { $parsedUrl = $null }
if (-not $parsedUrl -or -not $parsedUrl.Host) {
  Refuse 'NOUS_DATABASE_URL is not a parseable URL, so its host and port cannot be read.' `
         'Fix NOUS_DATABASE_URL in .env to the postgresql://host:port/database form.'
}
$pgHost = $parsedUrl.Host
$pgPort = if ($parsedUrl.Port -gt 0) { $parsedUrl.Port } else { 5432 }
$pgDatabase = $parsedUrl.AbsolutePath.TrimStart('/')

$handoffDir = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'nous' } else { Join-Path $env:USERPROFILE 'nous' }
$handoffPath = Join-Path $handoffDir 'host-endpoint.json'
# Service stdout goes to the OS temp area on purpose: raw process output is not
# repository content and must never accumulate under the checkout.
$logDir = Join-Path ([System.IO.Path]::GetTempPath()) 'nous\launcher-logs'

Say "checkout        $repo"
Say "cluster         ${pgHost}:${pgPort}/$pgDatabase"
Say "service         http://${serviceBind}:${servicePort}"

# ------------------------------------------------------------------- postgresql

function Test-PgBinMatchesCluster([string]$dir) {
  if (-not $dir) { return $false }
  foreach ($bin in @('pg_ctl.exe', 'pg_isready.exe')) {
    if (-not (Test-Path -LiteralPath (Join-Path $dir $bin) -PathType Leaf)) { return $false }
  }
  try {
    $reported = (& (Join-Path $dir 'pg_ctl.exe') --version 2>$null | Out-String).Trim()
  } catch { return $false }
  return $LASTEXITCODE -eq 0 -and $reported -match "PostgreSQL\)\s+$([regex]::Escape($clusterVersion))(?:\.|$)"
}

function Resolve-PgBin([string]$override) {
  # An explicit pin must never silently fall back to another installation.
  $pinned = if ($override) { $override } else { $env:NOUS_PG_BIN }
  if ($pinned -and $pinned.Trim()) {
    $pinned = $pinned.Trim()
    if (Test-PgBinMatchesCluster $pinned) { return $pinned }
    Refuse "the pinned PostgreSQL bin directory '$pinned' is incomplete or does not match the cluster's PG_VERSION $clusterVersion." `
           'Point -PgBin (or NOUS_PG_BIN) at the matching installation, or unset it to auto-detect.'
  }
  $candidates = @()
  $onPath = Get-Command pg_ctl.exe -ErrorAction SilentlyContinue
  if ($onPath) { $candidates += Split-Path -Parent $onPath.Source }
  $candidates += "C:\Program Files\PostgreSQL\$clusterVersion\bin"
  foreach ($candidate in ($candidates | Select-Object -Unique)) {
    if (Test-PgBinMatchesCluster $candidate) { return $candidate }
  }
  Refuse "matching PostgreSQL $clusterVersion binaries were not found for the existing PG_VERSION $clusterVersion cluster." `
         'Install the matching PostgreSQL version, or set NOUS_PG_BIN to its bin directory.'
}

$pgBinDir = Resolve-PgBin $PgBin
$script:pgCtl = Join-Path $pgBinDir 'pg_ctl.exe'
$pgIsReady = Join-Path $pgBinDir 'pg_isready.exe'

function Test-PgAccepting {
  & $pgIsReady -h $pgHost -p $pgPort -d $pgDatabase *> $null
  return ($LASTEXITCODE -eq 0)
}

# `pg_ctl status -D` reports the cluster in THIS data directory, and its
# reported port is what distinguishes "our cluster is up" from "something else
# answers on that port". pg_isready alone cannot tell those apart: it needs
# neither a correct database nor user to reply.
function Get-OwnClusterPort {
  $output = & $script:pgCtl -D $script:pgDataDir status 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) { return 0 }
  $match = [regex]::Match($output, '"?-p"?\s+"?(\d{1,5})"?')
  if ($match.Success) { return [int]$match.Groups[1].Value }
  # Running, but the port is not visible in its command line: fall back to the
  # configured port rather than claiming a mismatch we did not observe.
  return $pgPort
}

$ownClusterPort = Get-OwnClusterPort
if ($ownClusterPort -ne 0 -and $ownClusterPort -ne $pgPort) {
  Refuse "the cluster at $pgDataDir is running on port $ownClusterPort, but NOUS_DATABASE_URL points at port $pgPort." `
         'Align NOUS_DATABASE_URL with the running cluster, or stop that cluster yourself. This launcher will not start a second one.'
}
if ($ownClusterPort -ne 0) {
  if (-not (Test-PgAccepting)) {
    Refuse "the cluster at $pgDataDir reports running on port $pgPort but is not accepting connections for database '$pgDatabase'." `
           "Check '$(Join-Path $pgDataDir 'server.log')' and confirm the database exists. Nothing was deleted or reinitialised."
  }
  Say "postgresql      the cluster at $pgDataDir is already running on port $pgPort - reusing it"
} elseif (Test-PgAccepting) {
  # Answers on our port, but is NOT the cluster we were told to use. Starting
  # ours would fail on the port anyway; worse, proceeding would let the service
  # write its schema into a database the operator never named.
  Refuse "something is already accepting PostgreSQL connections on ${pgHost}:${pgPort}, but it is not the cluster at $pgDataDir." `
         'Stop that PostgreSQL instance, or point NOUS_DATABASE_URL/NOUS_PG_DATA_DIR at the one you actually mean. Nothing was modified.'
} else {
  Say "postgresql      starting existing cluster (PG_VERSION $clusterVersion) at $pgDataDir"
  if (Test-Path -LiteralPath (Join-Path $pgDataDir 'postmaster.pid') -PathType Leaf) {
    # Normal after a crash or a hard power-off. PostgreSQL clears it itself.
    Say 'postgresql      a leftover postmaster.pid is present; PostgreSQL recovers from that by itself'
  }
  $serverLog = Join-Path $pgDataDir 'server.log'
  & $pgCtl -D $pgDataDir -o "-p $pgPort" -l $serverLog start *> $null
  $deadline = (Get-Date).AddSeconds(45)
  while (-not (Test-PgAccepting) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 400 }
  if (-not (Test-PgAccepting)) {
    Refuse "the cluster at $pgDataDir did not start accepting connections on ${pgHost}:${pgPort} within 45 seconds." `
           "Read the tail of '$serverLog' for the reason. Nothing was deleted or reinitialised."
  }
  $script:startedPostgres = $true
  Say 'postgresql      accepting connections'
}

# ---------------------------------------------------------------------- service

function Read-Handoff {
  if (-not (Test-Path -LiteralPath $handoffPath -PathType Leaf)) { return $null }
  # A half-written or foreign file is "no handoff yet", never an error: the
  # service publishes this file by rename, and this runs in a polling loop.
  # Property access stays inside the try because Set-StrictMode turns a missing
  # property into a thrown exception rather than $null.
  try {
    $parsed = Get-Content -LiteralPath $handoffPath -Raw | ConvertFrom-Json
    if (-not $parsed.token -or -not $parsed.port -or -not $parsed.bind) { return $null }
    # The credential is only ever spent on loopback. Both other readers of this
    # file constrain the address the same way (isLoopback in
    # host-endpoint-handoff.ts, a parsed IpAddr in src-tauri/src/endpoint.rs);
    # a file naming any other host is treated as no handoff at all, so a
    # tampered or stale file can never send the bearer token off this machine.
    if (@('127.0.0.1', 'localhost', '::1') -notcontains [string]$parsed.bind) { return $null }
    return $parsed
  } catch { return $null }
}

# The one check that matters: does this exact credential actually authorise the
# reads the window will make? A 401 means the token is stale, not that the app
# is broken. Nothing about the token is printed either way.
function Test-HandoffAuthorises($handoff) {
  if (-not $handoff) { return $false }
  try {
    # No redirect following: a 3xx would re-send the Authorization header to
    # whatever host the response names.
    $response = Invoke-WebRequest -Uri "http://$($handoff.bind):$($handoff.port)/api/project" `
      -Headers @{ Authorization = "Bearer $($handoff.token)" } -UseBasicParsing -TimeoutSec 10 `
      -MaximumRedirection 0 -ErrorAction Stop
    return ($response.StatusCode -eq 200)
  } catch { return $false }
}

function Get-ServiceListenerPid {
  $connection = Get-NetTCPConnection -State Listen -LocalPort $servicePort -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($connection) { return [int]$connection.OwningProcess }
  return 0
}

$priorHandoff = Read-Handoff
$priorToken = if ($priorHandoff) { [string]$priorHandoff.token } else { '' }
$listenerPid = Get-ServiceListenerPid

if ($listenerPid -ne 0) {
  $script:serviceWasReused = $true
  Say "service         already listening on port $servicePort (pid $listenerPid) - reusing it"
  if (-not $priorHandoff) {
    Refuse "something is listening on port $servicePort (pid $listenerPid) but no usable $handoffPath exists, so the window would have every read refused." `
           'Stop that process and run this launcher again, or start the Nous service so it publishes its handoff.'
  }
  if ([int]$priorHandoff.port -ne $servicePort) {
    Refuse "the published handoff names port $($priorHandoff.port) but the configured service port is $servicePort, so the window would talk to the wrong service." `
           'Stop the stale service, delete nothing, and run this launcher again so a matching handoff is published.'
  }
  if (-not (Test-HandoffAuthorises $priorHandoff)) {
    Refuse "the service on port $servicePort did not accept its own published credential, so its handoff is stale or belongs to another instance." `
           "Stop the process holding port $servicePort (pid $listenerPid) and run this launcher again to get a fresh handoff."
  }
  Say 'service         published credential verified (GET /api/project -> 200)'
} else {
  $node = (Get-Command node.exe -ErrorAction SilentlyContinue)
  if (-not $node) {
    Refuse 'node.exe is not on PATH, so the lifecycle service cannot be started.' `
           'Install Node.js, or open a shell where node.exe resolves, then run this launcher again.'
  }
  $npm = (Get-Command npm.cmd -ErrorAction SilentlyContinue)
  if (-not $npm) {
    Refuse 'npm.cmd is not on PATH, so `npm run nous:v2:server` cannot be started.' `
           'Install npm, or open a shell where npm.cmd resolves, then run this launcher again.'
  }
  $tsxCli = Join-Path $repo 'node_modules\tsx\dist\cli.mjs'
  if (-not (Test-Path -LiteralPath $tsxCli -PathType Leaf)) {
    Refuse "dependencies are not installed in $repo (node_modules\tsx is missing), so the service cannot be started." `
           'Run npm install in the primary checkout once, then run this launcher again. This launcher never installs dependencies.'
  }
  # serverEnvSchema (architecture/src/lib/core/runtime-config.ts) rejects these
  # before the server ever listens. Naming them here turns a one-line config
  # error into a one-line message instead of a 90-second handoff timeout.
  if ((Setting 'NOUS_V2_API_TOKEN' '').Length -lt 32) {
    Refuse 'NOUS_V2_API_TOKEN is missing or shorter than the 32 characters the service requires, so it would exit before listening.' `
           'Set a NOUS_V2_API_TOKEN of at least 32 characters in .env, then run this launcher again.'
  }
  if (-not (Setting 'NOUS_PROJECT_SLUG' '')) {
    Refuse 'NOUS_PROJECT_SLUG is not set, and the service requires it explicitly, so it would exit before listening.' `
           'Set NOUS_PROJECT_SLUG in .env, then run this launcher again.'
  }
  $stamp = $startedAt.ToString('yyyyMMdd-HHmmss')
  $outLog = Join-Path $logDir "service-$stamp.out.log"
  $errLog = Join-Path $logDir "service-$stamp.err.log"
  Say "service         starting npm run nous:v2:server (log: $outLog)"
  try {
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
    $process = Start-Process -FilePath $npm.Source `
      -ArgumentList @('run', 'nous:v2:server') `
      -WorkingDirectory $repo -WindowStyle Hidden -PassThru `
      -RedirectStandardOutput $outLog -RedirectStandardError $errLog
  } catch {
    Refuse '`npm run nous:v2:server` could not be launched by Windows.' `
           "Check that npm works in this checkout and that '$logDir' is writable, then run this launcher again."
  }
  $script:servicePid = $process.Id
  $script:startedService = $true

  # Wait for the real condition, not a clock: a handoff whose token is NOT the
  # one that was there before, which the service itself honours right now.
  $fresh = $null
  $deadline = (Get-Date).AddSeconds(90)
  while ((Get-Date) -lt $deadline) {
    $candidate = Read-Handoff
    if ($candidate -and [int]$candidate.port -eq $servicePort -and [string]$candidate.token -ne $priorToken -and (Test-HandoffAuthorises $candidate)) {
      $fresh = $candidate
      break
    }
    if ((Get-ServiceListenerPid) -eq 0 -and $process.HasExited) { break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $fresh) {
    $exitNote = if ($process.HasExited) { " The service process exited with code $($process.ExitCode)." } else { '' }
    Refuse "the service never published a fresh, working handoff at $handoffPath within 90 seconds.$exitNote" `
           "Read '$errLog' and '$outLog' for the reason. PostgreSQL and the data directory were not touched."
  }
  Say 'service         fresh credential published and verified (GET /api/project -> 200)'
}

# ----------------------------------------------------------------------- window

# scripts/rust-env.ps1 is deliberately bypassed here. It requires a
# rustup-managed layout (~/.cargo/bin/cargo.exe plus rustup.exe) that does not
# exist on this machine: only ~/.rustup/toolchains/ is present, so that helper
# throws before it can resolve anything. This resolves the toolchain directly
# from RUSTUP_HOME, and reuses the SAME CARGO_TARGET_DIR the helper defines so
# an existing build is reused instead of recompiled.
function Resolve-Toolchain {
  $rustupHome = if ($env:RUSTUP_HOME) { $env:RUSTUP_HOME } else { Join-Path $env:USERPROFILE '.rustup' }
  $toolchainsDir = Join-Path $rustupHome 'toolchains'
  if (-not (Test-Path -LiteralPath $toolchainsDir -PathType Container)) {
    Refuse "no Rust toolchains directory at '$toolchainsDir', so the desktop window cannot be built." `
           'Install a Rust toolchain, or set RUSTUP_HOME to an installation that has one. This launcher never installs one.'
  }
  $pinned = $env:NOUS_RUST_TOOLCHAIN
  $names = if ($pinned) { @($pinned) } else {
    # This host is known to build through LLVM-MinGW. Do not silently switch to
    # MSVC just because another toolchain happens to be installed: that changes
    # the linker/runtime contract rather than discovering the approved one.
    @(Get-ChildItem -LiteralPath $toolchainsDir -Directory | Select-Object -ExpandProperty Name |
      Where-Object { $_ -like '*gnullvm*' } | Sort-Object -Descending)
  }
  foreach ($name in $names) {
    if ($name -notlike '*gnullvm*') { continue }
    $bin = Join-Path $toolchainsDir "$name\bin"
    $cargo = Join-Path $bin 'cargo.exe'
    $rustc = Join-Path $bin 'rustc.exe'
    if ((Test-Path -LiteralPath $cargo -PathType Leaf) -and (Test-Path -LiteralPath $rustc -PathType Leaf)) {
      return @{ Name = $name; Cargo = $cargo; Bin = $bin }
    }
  }
  $what = if ($pinned) { "the pinned toolchain '$pinned' is not a complete gnullvm toolchain" } else { "no complete gnullvm toolchain exists under '$toolchainsDir'" }
  Refuse "$what, so the desktop window cannot be built with the approved linker/runtime." `
         'Install the stable-x86_64-pc-windows-gnullvm toolchain, or set NOUS_RUST_TOOLCHAIN to one that is already installed.'
}

function Resolve-LlvmBin {
  if ($env:NOUS_LLVM_BIN -and $env:NOUS_LLVM_BIN.Trim()) { return $env:NOUS_LLVM_BIN.Trim() }
  $onPath = Get-Command x86_64-w64-mingw32-clang.exe -ErrorAction SilentlyContinue
  if ($onPath) { return Split-Path -Parent $onPath.Source }
  # The WinGet package keeps its version in the directory name, so glob for it
  # rather than hardcoding a dated path that a package update would break.
  # LOCALAPPDATA can be unset (service account, stripped environment); the
  # handoff path above already tolerates that, so this must too rather than
  # throwing a raw Join-Path error.
  $localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { '' }
  $packages = if ($localAppData) { Join-Path $localAppData 'Microsoft\WinGet\Packages' } else { '' }
  if ($packages -and (Test-Path -LiteralPath $packages -PathType Container)) {
    $found = Get-ChildItem -LiteralPath $packages -Directory -Filter '*LLVM-MinGW*' -ErrorAction SilentlyContinue |
      ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -Directory -Filter 'llvm-mingw-*' -ErrorAction SilentlyContinue } |
      ForEach-Object { Join-Path $_.FullName 'bin' } |
      Where-Object { Test-Path -LiteralPath (Join-Path $_ 'x86_64-w64-mingw32-clang.exe') -PathType Leaf } |
      Sort-Object -Descending | Select-Object -First 1
    if ($found) { return $found }
  }
  return ''
}

if ($NoWindow) {
  Say 'window          skipped (-NoWindow): dependencies are up and verified'
  if ($startedService -and -not $KeepService) { Stop-StartedService }
  elseif ($startedService) { Say 'note            the started service is left running (-KeepService)' }
  Stop-StartedPostgres
  if ($startedPostgres) { Say 'note            the started PostgreSQL cluster is left running (-KeepService or a pre-existing service depends on it)' }
  exit 0
}

$windowExit = 0
try {
  $toolchain = Resolve-Toolchain
  $llvmBin = ''
  if ($toolchain.Name -like '*gnullvm*') {
    $llvmBin = Resolve-LlvmBin
    if (-not $llvmBin -or -not (Test-Path -LiteralPath (Join-Path $llvmBin 'x86_64-w64-mingw32-clang.exe') -PathType Leaf)) {
      Refuse "the '$($toolchain.Name)' toolchain needs the LLVM-MinGW linker and x86_64-w64-mingw32-clang.exe was not found." `
             'Install LLVM-MinGW (winget install MartinStorsjo.LLVM-MinGW.UCRT) or set NOUS_LLVM_BIN to its bin directory.'
    }
    if (-not (Test-Path -LiteralPath (Join-Path $llvmBin 'libunwind.dll') -PathType Leaf)) {
      Refuse "the linker directory '$llvmBin' is missing libunwind.dll, so the built window would not run." `
             'Point NOUS_LLVM_BIN at a complete LLVM-MinGW bin directory.'
    }
  }

  Say "window          toolchain $($toolchain.Name)"
  # The shared target directory is anchored to the PRIMARY checkout, the same
  # one scripts/rust-env.ps1 resolves via --git-common-dir. Using $repo would
  # build a second multi-gigabyte target tree when run from a worktree.
  $gitCommonDir = & git -C $repo rev-parse --path-format=absolute --git-common-dir 2>$null
  $primaryCheckout = if ($LASTEXITCODE -eq 0 -and $gitCommonDir) { Split-Path -Parent $gitCommonDir } else { $repo }
  $env:CARGO_TARGET_DIR = Join-Path $primaryCheckout '.cache\cargo-target-shared'
  # The toolchain bin goes on PATH as well as the linker. Without a
  # ~/.cargo/bin shim on this machine there is no bare `rustc` to find, and a
  # build script (embed-resource, via tauri-build) shells out to exactly that
  # and panics with "couldn't get rustc version" before the window can build.
  $env:Path = "$($toolchain.Bin);$env:Path"
  if ($llvmBin) { $env:Path = "$llvmBin;$env:Path" }
  Say 'window          cargo run --bin nous-host (the first build can take a while)'
  Push-Location (Join-Path $repo 'src-tauri')
  try { & $toolchain.Cargo run --bin nous-host }
  finally { Pop-Location }
  $windowExit = $LASTEXITCODE
  if ($windowExit -ne 0) { Say "window          exited with code $windowExit" }
} finally {
  Stop-StartedService
  Stop-StartedPostgres
  if ($startedPostgres) { Say 'note            the started PostgreSQL cluster is left running (-KeepService or a pre-existing service depends on it)' }
}
exit $windowExit
