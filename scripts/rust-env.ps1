<#
.SYNOPSIS
    Resolve an installed Windows Rust toolchain and shared build caches.
.DESCRIPTION
    No installation or project-sibling scanning. Cargo/rustup use their standard
    homes or explicit environment; a nonstandard linker uses NOUS_LLVM_BIN.
    Build caches are anchored to the primary checkout through Cargo's own
    CARGO_TARGET_DIR and SCCACHE_DIR locking/configuration mechanisms. Private
    runtime data is never shared. See nous-worktree-sharing/SKILL.md.
.PARAMETER PrintOnly
    Report resolved paths without changing the caller's environment.
#>
[CmdletBinding()]
param([switch]$PrintOnly)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$gitCommonDir = & git -C $repo rev-parse --path-format=absolute --git-common-dir
if ($LASTEXITCODE -ne 0 -or -not $gitCommonDir) { throw 'Not inside a Git checkout.' }
$primaryCheckout = Split-Path -Parent $gitCommonDir
$rustupHome = if ($env:RUSTUP_HOME) { $env:RUSTUP_HOME } else { Join-Path $env:USERPROFILE '.rustup' }
$cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $env:USERPROFILE '.cargo' }
$cargoExe = Join-Path $cargoHome 'bin\cargo.exe'
if (-not (Test-Path -LiteralPath $cargoExe -PathType Leaf)) {
    $command = Get-Command cargo.exe -ErrorAction SilentlyContinue
    if (-not $command) { throw 'Cargo not found. Put cargo.exe on PATH or set CARGO_HOME to its installation.' }
    $cargoExe = $command.Source
}
$rustupExe = Join-Path (Split-Path -Parent $cargoExe) 'rustup.exe'
if (-not (Test-Path -LiteralPath $rustupExe -PathType Leaf)) { throw 'This helper requires a rustup-managed Cargo installation.' }

$toolchain = $env:NOUS_RUST_TOOLCHAIN
if (-not $toolchain) {
    $active = & $rustupExe show active-toolchain
    if ($LASTEXITCODE -ne 0 -or -not $active) { throw 'Select an installed toolchain with NOUS_RUST_TOOLCHAIN or rustup default.' }
    $toolchain = ($active -split '\s+')[0]
}
$toolchainBin = Join-Path $rustupHome "toolchains\$toolchain\bin"
if (-not (Test-Path -LiteralPath (Join-Path $toolchainBin 'rustc.exe') -PathType Leaf)) {
    throw 'Selected Rust toolchain is not installed; this helper never installs one.'
}
$llvmBin = $env:NOUS_LLVM_BIN
if ($toolchain -like '*gnullvm*') {
    if (-not $llvmBin) {
        $linker = Get-Command x86_64-w64-mingw32-clang.exe -ErrorAction SilentlyContinue
        if ($linker) { $llvmBin = Split-Path -Parent $linker.Source }
    }
    if (-not $llvmBin -or -not (Test-Path -LiteralPath (Join-Path $llvmBin 'x86_64-w64-mingw32-clang.exe') -PathType Leaf)) {
        throw 'gnullvm requires LLVM-MinGW on PATH or NOUS_LLVM_BIN pointing to its bin directory.'
    }
    if (-not (Test-Path -LiteralPath (Join-Path $llvmBin 'libunwind.dll') -PathType Leaf)) {
        throw 'LLVM-MinGW runtime libunwind.dll is missing from the selected linker directory.'
    }
}
$resolved = [ordered]@{
    PrimaryCheckout = $primaryCheckout
    Toolchain = $toolchain
    CargoExe = $cargoExe
    RUSTUP_HOME = $rustupHome
    CARGO_HOME = $cargoHome
    CARGO_TARGET_DIR = Join-Path $primaryCheckout '.cache\cargo-target-shared'
    SCCACHE_DIR = Join-Path $primaryCheckout '.cache\sccache'
    LinkerBin = $llvmBin
}
if ($PrintOnly) { return [pscustomobject]$resolved }
$env:RUSTUP_HOME = $rustupHome
$env:CARGO_HOME = $cargoHome
$env:CARGO_TARGET_DIR = $resolved.CARGO_TARGET_DIR
$env:SCCACHE_DIR = $resolved.SCCACHE_DIR
$env:NOUS_CARGO = $cargoExe
$env:NOUS_RUST_TOOLCHAIN = $toolchain
if ($llvmBin) { $env:PATH = "$llvmBin;$env:PATH" }
Write-Host "Rust toolchain: $toolchain"
Write-Host "Shared target:  $env:CARGO_TARGET_DIR"
