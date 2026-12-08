// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Cross-platform ACP CLI binary discovery and bounded, cached `--version`
//! probing (`cli_discovery.rs`).
//!
//! Mirrors the TypeScript diagnostic rules in `scripts/local-doctor.ts`:
//! - Searches `PATH` in order with per-entry fallthrough when a candidate is
//!   not a regular executable file (e.g. a directory or non-executable file).
//! - Skips empty, malformed, and non-absolute `PATH` entries.
//! - Honors Windows `PATHEXT` restricted to the safe executable allowlist
//!   (`.COM`, `.EXE`, `.BAT`, `.CMD`).
//! - Falls back to known vendor install directories (`~/.local/bin` on POSIX;
//!   `%LOCALAPPDATA%\agy\bin`, `%LOCALAPPDATA%\cursor-agent`, and
//!   `%USERPROFILE%\.local\bin` on Windows).
//! - Bounds `--version` probing with `Stdio::null()` stdin/stderr, a strict
//!   256-byte stdout read cap, a ~2 s wall-clock timeout that terminates the
//!   child's process group, and an in-memory cache keyed by binary path and
//!   file metadata fingerprint.

use crate::acp::process_tree;
use crate::settings_store::looks_like_raw_secret_token;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

pub const MAX_PATH_ENTRIES: usize = 128;
const MAX_RAW_PATH_SEGMENTS: usize = 4096;
pub const VERSION_PROBE_TIMEOUT: Duration = Duration::from_secs(2);
pub const VERSION_PROBE_MAX_BYTES: usize = 256;
const VERSION_PROBE_DRAIN_MAX_BYTES: usize = 4096;
const VERSION_NEGATIVE_CACHE_TTL: Duration = Duration::from_secs(60);
const VERSION_CACHE_MAX_ENTRIES: usize = 64;

const DEFAULT_WINDOWS_PATHEXT: &[&str] = &[".COM", ".EXE", ".BAT", ".CMD"];
const SAFE_WINDOWS_EXTENSIONS: &[&str] = &[".COM", ".EXE", ".BAT", ".CMD"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DiscoveryPlatform {
    Posix,
    Windows,
}

impl DiscoveryPlatform {
    pub(crate) const fn current() -> Self {
        if cfg!(windows) {
            Self::Windows
        } else {
            Self::Posix
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct CandidateFileInfo {
    pub(crate) is_file: bool,
    pub(crate) is_executable: bool,
}

pub(crate) fn probe_real_file(path: &Path) -> Option<CandidateFileInfo> {
    let meta = std::fs::metadata(path).ok()?;
    let is_file = meta.is_file();
    #[cfg(unix)]
    let is_executable = {
        use std::os::unix::fs::PermissionsExt;
        (meta.permissions().mode() & 0o111) != 0
    };
    #[cfg(not(unix))]
    let is_executable = true;
    Some(CandidateFileInfo {
        is_file,
        is_executable,
    })
}

pub(crate) fn is_custom_binary_runnable(path: &Path) -> bool {
    probe_real_file(path).is_some_and(|info| {
        if cfg!(windows) {
            info.is_file
        } else {
            info.is_file && info.is_executable
        }
    })
}

fn is_windows_drive_abs(entry: &str) -> bool {
    let bytes = entry.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
}

fn is_absolute_dir_for_platform(entry: &str, platform: DiscoveryPlatform) -> bool {
    match platform {
        DiscoveryPlatform::Posix => entry.starts_with('/'),
        DiscoveryPlatform::Windows => is_windows_drive_abs(entry),
    }
}

fn normalize_dir_entry(raw: &str, platform: DiscoveryPlatform) -> Option<String> {
    let mut trimmed = raw.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed = trimmed[1..trimmed.len() - 1].trim();
    }
    if trimmed.is_empty() || trimmed.contains(['\0', '\r', '\n']) {
        return None;
    }
    if !is_absolute_dir_for_platform(trimmed, platform) {
        return None;
    }
    match platform {
        DiscoveryPlatform::Posix => {
            let stripped = trimmed.trim_end_matches('/');
            if stripped.is_empty() {
                Some("/".to_string())
            } else {
                Some(stripped.to_string())
            }
        }
        DiscoveryPlatform::Windows => {
            let stripped = trimmed.trim_end_matches(['\\', '/']);
            if stripped.len() == 2 && stripped.as_bytes()[1] == b':' {
                Some(format!("{stripped}\\"))
            } else {
                Some(stripped.to_string())
            }
        }
    }
}

fn join_for_platform(dir: &str, segment: &str, platform: DiscoveryPlatform) -> String {
    match platform {
        DiscoveryPlatform::Posix => {
            if dir == "/" {
                format!("/{segment}")
            } else {
                format!("{dir}/{segment}")
            }
        }
        DiscoveryPlatform::Windows => {
            if dir.ends_with('\\') || dir.ends_with('/') {
                format!("{dir}{segment}")
            } else {
                format!("{dir}\\{segment}")
            }
        }
    }
}

fn dir_dedup_key(dir: &str, platform: DiscoveryPlatform) -> String {
    match platform {
        DiscoveryPlatform::Windows => dir.replace('/', "\\").to_ascii_lowercase(),
        DiscoveryPlatform::Posix => dir.to_string(),
    }
}

fn parse_windows_pathext(raw: Option<&str>) -> Vec<String> {
    let Some(value) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return DEFAULT_WINDOWS_PATHEXT
            .iter()
            .map(|ext| (*ext).to_string())
            .collect();
    };
    let mut out = Vec::new();
    for part in value.split(';') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let normalized = if trimmed.starts_with('.') {
            trimmed.to_ascii_uppercase()
        } else {
            format!(".{}", trimmed.to_ascii_uppercase())
        };
        if SAFE_WINDOWS_EXTENSIONS.contains(&normalized.as_str())
            && !out.iter().any(|existing| existing == &normalized)
        {
            out.push(normalized);
        }
    }
    out
}

fn candidate_filenames(name: &str, platform: DiscoveryPlatform, extensions: &[String]) -> Vec<String> {
    match platform {
        DiscoveryPlatform::Posix => vec![name.to_string()],
        DiscoveryPlatform::Windows => {
            let upper_name = name.to_ascii_uppercase();
            if extensions.iter().any(|ext| upper_name.ends_with(ext)) {
                return vec![name.to_string()];
            }
            let mut out = Vec::with_capacity(extensions.len() * 2);
            for ext in extensions {
                let upper = format!("{name}{ext}");
                let lower = format!("{name}{}", ext.to_ascii_lowercase());
                if !out.iter().any(|existing| existing == &upper) {
                    out.push(upper);
                }
                if !out.iter().any(|existing| existing == &lower) {
                    out.push(lower);
                }
            }
            out
        }
    }
}

fn candidate_has_allowed_windows_ext(candidate: &str, extensions: &[String]) -> bool {
    let upper = candidate.to_ascii_uppercase();
    extensions.iter().any(|ext| upper.ends_with(ext))
}

fn is_candidate_runnable(
    info: Option<CandidateFileInfo>,
    candidate: &str,
    platform: DiscoveryPlatform,
    extensions: &[String],
) -> bool {
    let Some(info) = info else {
        return false;
    };
    if !info.is_file {
        return false;
    }
    match platform {
        DiscoveryPlatform::Posix => info.is_executable,
        DiscoveryPlatform::Windows => candidate_has_allowed_windows_ext(candidate, extensions),
    }
}

fn parse_path_dirs(path_var: &str, platform: DiscoveryPlatform) -> Vec<String> {
    let sep = match platform {
        DiscoveryPlatform::Windows => ';',
        DiscoveryPlatform::Posix => ':',
    };
    let mut dirs = Vec::new();
    for raw in path_var.split(sep).take(MAX_RAW_PATH_SEGMENTS) {
        if let Some(dir) = normalize_dir_entry(raw, platform) {
            dirs.push(dir);
            if dirs.len() >= MAX_PATH_ENTRIES {
                break;
            }
        }
    }
    dirs
}

pub(crate) fn known_install_dirs_with_env<F>(
    names: &[&str],
    platform: DiscoveryPlatform,
    mut env_lookup: F,
) -> Vec<String>
where
    F: FnMut(&str) -> Option<String>,
{
    let mut raw_dirs = Vec::new();
    match platform {
        DiscoveryPlatform::Posix => {
            if let Some(home) = env_lookup("HOME").and_then(|v| normalize_dir_entry(&v, platform)) {
                raw_dirs.push(join_for_platform(
                    &join_for_platform(&home, ".local", platform),
                    "bin",
                    platform,
                ));
            }
        }
        DiscoveryPlatform::Windows => {
            let profile = env_lookup("USERPROFILE")
                .or_else(|| env_lookup("HOME"))
                .and_then(|v| normalize_dir_entry(&v, platform));
            let local_appdata = env_lookup("LOCALAPPDATA")
                .and_then(|v| normalize_dir_entry(&v, platform))
                .or_else(|| {
                    profile.as_deref().map(|p| {
                        join_for_platform(
                            &join_for_platform(p, "AppData", platform),
                            "Local",
                            platform,
                        )
                    })
                });
            if let Some(local) = local_appdata.as_deref() {
                if names.iter().any(|n| n.eq_ignore_ascii_case("agy")) {
                    raw_dirs.push(join_for_platform(
                        &join_for_platform(local, "agy", platform),
                        "bin",
                        platform,
                    ));
                }
                if names.iter().any(|n| n.eq_ignore_ascii_case("cursor-agent")) {
                    raw_dirs.push(join_for_platform(local, "cursor-agent", platform));
                }
            }
            if let Some(prof) = profile.as_deref() {
                raw_dirs.push(join_for_platform(
                    &join_for_platform(prof, ".local", platform),
                    "bin",
                    platform,
                ));
            }
        }
    }
    raw_dirs
        .into_iter()
        .filter_map(|d| normalize_dir_entry(&d, platform))
        .collect()
}

/// Core injectable cross-platform binary resolver:
/// 1. Walks absolute `PATH` entries in order (skipping empty/relative/UNC entries).
/// 2. Falls through when a candidate is missing, non-file, or non-executable.
/// 3. Applies safe Windows `PATHEXT` (`.COM`, `.EXE`, `.BAT`, `.CMD`) on Windows.
/// 4. Optionally appends known vendor install directories after `PATH`.
pub(crate) fn resolve_binary_with<E, P>(
    names: &[&str],
    path_var: &str,
    include_known_dirs: bool,
    platform: DiscoveryPlatform,
    mut env_lookup: E,
    mut probe_file: P,
) -> Option<PathBuf>
where
    E: FnMut(&str) -> Option<String>,
    P: FnMut(&Path) -> Option<CandidateFileInfo>,
{
    let pathext_raw = if platform == DiscoveryPlatform::Windows {
        env_lookup("PATHEXT")
    } else {
        None
    };
    let extensions = if platform == DiscoveryPlatform::Windows {
        parse_windows_pathext(pathext_raw.as_deref())
    } else {
        Vec::new()
    };

    let mut search_dirs = parse_path_dirs(path_var, platform);
    if include_known_dirs {
        search_dirs.extend(known_install_dirs_with_env(names, platform, env_lookup));
    }

    let mut seen_dirs = HashSet::new();
    for dir in search_dirs {
        if !seen_dirs.insert(dir_dedup_key(&dir, platform)) {
            continue;
        }
        for name in names {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                continue;
            }
            for filename in candidate_filenames(trimmed, platform, &extensions) {
                let full_str = join_for_platform(&dir, &filename, platform);
                let full_path = PathBuf::from(&full_str);
                let info = probe_file(&full_path);
                if is_candidate_runnable(info, &full_str, platform, &extensions) {
                    return Some(full_path);
                }
            }
        }
    }
    None
}

/// Resolve a binary from an explicit `PATH` string on the current host OS
/// (without probing host known install dirs — used when callers inject an
/// isolated search path).
#[cfg(test)]
pub(in crate::acp) fn resolve_binary_in_path(names: &[&str], path: &str) -> Option<PathBuf> {
    resolve_binary_with(
        names,
        path,
        false,
        DiscoveryPlatform::current(),
        |k| std::env::var(k).ok(),
        probe_real_file,
    )
}

/// Resolve a binary from the host environment (`PATH` in order, then known
/// vendor install directories).
pub(in crate::acp) fn resolve_binary_from_env<F>(names: &[&str], mut env_lookup: F) -> Option<PathBuf>
where
    F: FnMut(&str) -> Option<String>,
{
    let platform = DiscoveryPlatform::current();
    let path_var = if platform == DiscoveryPlatform::Windows {
        env_lookup("PATH")
            .or_else(|| env_lookup("Path"))
            .unwrap_or_default()
    } else {
        env_lookup("PATH").unwrap_or_default()
    };
    resolve_binary_with(names, &path_var, true, platform, env_lookup, probe_real_file)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct FileFingerprint {
    size: u64,
    modified: Option<SystemTime>,
}

fn file_fingerprint(path: &Path) -> Option<FileFingerprint> {
    let meta = std::fs::metadata(path).ok()?;
    Some(FileFingerprint {
        size: meta.len(),
        modified: meta.modified().ok(),
    })
}

#[derive(Clone, Debug)]
struct CachedVersion {
    fingerprint: Option<FileFingerprint>,
    value: Option<String>,
    expires_at: Option<Instant>,
}

fn version_cache() -> &'static Mutex<HashMap<PathBuf, CachedVersion>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedVersion>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

#[cfg(test)]
pub(crate) fn clear_version_cache_for_test() {
    let mut guard = version_cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.clear();
}

fn read_bounded_version_bytes<R: Read>(mut reader: R, limit: usize) -> (Vec<u8>, bool) {
    let mut buf = Vec::with_capacity(limit.min(256));
    let mut chunk = [0u8; 64];
    while buf.len() < limit {
        let remaining = limit - buf.len();
        let to_read = remaining.min(chunk.len());
        match reader.read(&mut chunk[..to_read]) {
            Ok(0) => return (buf, false),
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return (buf, false),
        }
    }
    // Drain and discard a bounded tail while keeping only the first `limit`
    // bytes so moderately verbose `--version` outputs and usage/error banners
    // exit cleanly with their real exit status instead of premature SIGPIPE.
    let mut drained = 0usize;
    let mut discard = [0u8; 256];
    let mut hit_drain_cap = false;
    while drained < VERSION_PROBE_DRAIN_MAX_BYTES {
        let to_read = (VERSION_PROBE_DRAIN_MAX_BYTES - drained).min(discard.len());
        match reader.read(&mut discard[..to_read]) {
            Ok(0) => break,
            Ok(n) => {
                drained += n;
                if drained >= VERSION_PROBE_DRAIN_MAX_BYTES {
                    hit_drain_cap = true;
                    break;
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    (buf, hit_drain_cap)
}

pub(crate) fn parse_sanitized_version_line(raw_bytes: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(raw_bytes);
    let line = text.lines().next()?.trim();
    let lower = line.to_ascii_lowercase();
    if line.is_empty()
        || line.len() > 80
        || line.chars().any(char::is_control)
        || lower.contains("token")
        || lower.contains("bearer")
        || lower.contains("secret")
        || looks_like_raw_secret_token(line)
    {
        return None;
    }
    Some(line.to_string())
}

fn is_broken_pipe_exit(status: std::process::ExitStatus) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        status.signal() == Some(13) || status.code() == Some(141)
    }
    #[cfg(not(unix))]
    {
        let _ = status;
        false
    }
}

/// Run `<binary> --version` with strict bounds:
/// - `stdin` and `stderr` set to `Stdio::null()` (cannot block on input or stderr pipe).
/// - Child spawned in its own process group so timeouts reap any grandchildren too.
/// - Strictly capped at `VERSION_PROBE_MAX_BYTES` (`256`) stdout bytes read.
/// - Bounded by `timeout`; on timeout, terminates and reaps the child process group
///   and returns `None` without blocking on lingering pipe readers.
pub(crate) fn probe_version_line_uncached(binary: &Path, timeout: Duration) -> Option<String> {
    if !is_custom_binary_runnable(binary) {
        return None;
    }
    let mut cmd = Command::new(binary);
    process_tree::configure_process_group(&mut cmd);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = cmd.spawn().ok()?;
    let child_pid = child.id();
    let stdout = child.stdout.take()?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let result = read_bounded_version_bytes(stdout, VERSION_PROBE_MAX_BYTES);
        let _ = tx.send(result);
    });

    let deadline = Instant::now() + timeout;
    let mut slot = Some(child);
    let exit_status = loop {
        let live = slot.as_mut()?;
        match live.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() >= deadline => {
                let _ = process_tree::reap_child(&mut slot, Duration::from_millis(500));
                break None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(_) => {
                let _ = process_tree::reap_child(&mut slot, Duration::from_millis(500));
                break None;
            }
        }
    };

    let status = exit_status?;

    // Wait only up to the remaining budget (min 50 ms) for the stdout reader so a
    // detached grandchild holding stdout open cannot hang this call.
    let read_wait = deadline
        .saturating_duration_since(Instant::now())
        .max(Duration::from_millis(50));
    let Ok((bytes, hit_drain_cap)) = rx.recv_timeout(read_wait) else {
        process_tree::cleanup_detached_descendants(child_pid, Duration::from_millis(300));
        let _ = slot.take();
        return None;
    };
    let _ = slot.take();

    // Accept exit 0, or a Unix broken-pipe exit (SIGPIPE / 141) caused solely
    // by closing stdout after reaching the bounded drain ceiling.
    // Non-zero exits (e.g. exit 1/2 verbose usage banners) are rejected.
    if !status.success() && !(hit_drain_cap && is_broken_pipe_exit(status)) {
        return None;
    }
    parse_sanitized_version_line(&bytes)
}

/// Cached, bounded `<binary> --version` lookup keyed by binary path and file
/// size/mtime fingerprint.
pub(in crate::acp) fn version_line(binary: &Path) -> Option<String> {
    let key = binary.to_path_buf();
    let fingerprint = file_fingerprint(binary);
    let now = Instant::now();

    {
        let cache = version_cache()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(entry) = cache.get(&key) {
            let fingerprint_matches = entry.fingerprint == fingerprint;
            let not_expired = entry.expires_at.is_none_or(|exp| now < exp);
            if fingerprint_matches && not_expired {
                return entry.value.clone();
            }
        }
    }

    let probed = probe_version_line_uncached(binary, VERSION_PROBE_TIMEOUT);
    let expires_at = if probed.is_some() {
        None
    } else {
        Some(Instant::now() + VERSION_NEGATIVE_CACHE_TTL)
    };

    {
        let mut cache = version_cache()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if cache.len() >= VERSION_CACHE_MAX_ENTRIES && !cache.contains_key(&key) {
            cache.clear();
        }
        cache.insert(
            key,
            CachedVersion {
                fingerprint,
                value: probed.clone(),
                expires_at,
            },
        );
    }

    probed
}
