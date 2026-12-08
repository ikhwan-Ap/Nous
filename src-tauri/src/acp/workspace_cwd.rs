// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Validated workspace folder (`cwd`) persistence, environment-override
//! precedence (`NOUS_HARNESS_CWD`), and runtime switching for the ACP desk.
//!
//! Security invariants:
//! - Every persisted or operator-selected workspace directory must be an
//!   existing, absolute, canonical directory (`fs::canonicalize`).
//! - Symlinks are canonicalized before policy checks; symlinks resolving to a
//!   filesystem root, the user's home directory itself, or a sensitive system
//!   or credential directory are refused fail-closed.
//! - `NOUS_HARNESS_CWD` (when non-empty and valid) always overrides persisted
//!   settings and is explicitly reported as `source: "env"`.
//! - Switching the workspace directory is refused with `"thread_running"` while
//!   any thread is `running` or `loading_session`.

use crate::acp::AcpRuntime;
use crate::contract::Refusal;
use crate::settings_store::{
    is_valid_project_id, looks_like_raw_secret_token, GlobalSettings, SettingsError, SettingsStore,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const WORKSPACE_CWD_ENV_VAR: &str = "NOUS_HARNESS_CWD";
pub const MAX_WORKSPACE_CWD_BYTES: usize = 4096;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceCwdSource {
    Env,
    Settings,
    Default,
}

impl WorkspaceCwdSource {
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Env => "env",
            Self::Settings => "settings",
            Self::Default => "default",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCwdDto {
    pub cwd: String,
    pub source: WorkspaceCwdSource,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceCwdError {
    UnauthorizedWindow,
    HostUnavailable,
    ThreadRunning,
    InvalidPath,
    RelativePath,
    NotFound,
    NotADirectory,
    FilesystemRoot,
    HomeDirectory,
    SensitiveDirectory,
    InvalidProjectId,
    SettingsIoFailed,
}

impl WorkspaceCwdError {
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::UnauthorizedWindow => "unauthorized_window",
            Self::HostUnavailable => "host_unavailable",
            Self::ThreadRunning => "thread_running",
            Self::InvalidPath => "invalid_path",
            Self::RelativePath => "relative_path",
            Self::NotFound => "not_found",
            Self::NotADirectory => "not_a_directory",
            Self::FilesystemRoot => "filesystem_root",
            Self::HomeDirectory => "home_directory",
            Self::SensitiveDirectory => "sensitive_directory",
            Self::InvalidProjectId => "invalid_project_id",
            Self::SettingsIoFailed => "settings_io_failed",
        }
    }
}

impl std::fmt::Display for WorkspaceCwdError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

impl std::error::Error for WorkspaceCwdError {}

fn is_windows_drive_abs(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
}

fn is_unc_path(s: &str) -> bool {
    s.starts_with(r"\\?\UNC\")
        || s.starts_with(r"\\?\unc\")
        || s.starts_with("//?/UNC/")
        || s.starts_with("//?/unc/")
        || ((s.starts_with(r"\\") || s.starts_with("//"))
            && !(s.starts_with(r"\\?\") && is_windows_drive_abs(&s[4..]))
            && !(s.starts_with("//?/") && is_windows_drive_abs(&s[4..])))
}

pub(crate) fn strip_windows_verbatim_prefix(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\")
        && is_windows_drive_abs(rest) {
            return PathBuf::from(rest);
        }
    path
}

fn current_home_dir() -> Option<PathBuf> {
    if cfg!(windows) {
        std::env::var_os("USERPROFILE")
            .filter(|v| !v.is_empty())
            .or_else(|| std::env::var_os("HOME").filter(|v| !v.is_empty()))
            .map(PathBuf::from)
    } else {
        std::env::var_os("HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WorkspaceOs {
    Linux,
    MacOs,
    Windows,
}

impl WorkspaceOs {
    pub(crate) const fn current() -> Self {
        if cfg!(windows) {
            Self::Windows
        } else if cfg!(target_os = "macos") {
            Self::MacOs
        } else {
            Self::Linux
        }
    }

    const fn is_windows(self) -> bool {
        matches!(self, Self::Windows)
    }
}

fn split_normalized_components(raw: &str, windows: bool) -> Option<(Option<char>, Vec<String>)> {
    let stripped = if let Some(rest) = raw.strip_prefix(r"\\?\") {
        if is_windows_drive_abs(rest) {
            rest
        } else {
            return None;
        }
    } else if let Some(rest) = raw.strip_prefix("//?/") {
        if is_windows_drive_abs(rest) {
            rest
        } else {
            return None;
        }
    } else {
        raw
    };

    if is_unc_path(stripped) {
        return None;
    }

    if windows {
        if !is_windows_drive_abs(stripped) {
            return None;
        }
        let drive = stripped.as_bytes()[0].to_ascii_lowercase() as char;
        let tail = &stripped[2..];
        let segs: Vec<String> = tail
            .split(['\\', '/'])
            .filter(|s| !s.is_empty())
            .map(|s| s.to_ascii_lowercase())
            .collect();
        if segs.iter().any(|s| s == "." || s == "..") {
            return None;
        }
        Some((Some(drive), segs))
    } else {
        if !stripped.starts_with('/') {
            return None;
        }
        let segs: Vec<String> = stripped
            .split('/')
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
        if segs.iter().any(|s| s == "." || s == "..") {
            return None;
        }
        Some((None, segs))
    }
}

fn segments_have_prefix_ci(segs: &[String], prefix: &[&str]) -> bool {
    segs.len() >= prefix.len()
        && segs
            .iter()
            .zip(prefix.iter())
            .all(|(seg, expected)| seg.eq_ignore_ascii_case(expected))
}

fn segments_equal_ci(segs: &[String], expected: &[&str]) -> bool {
    segs.len() == expected.len() && segments_have_prefix_ci(segs, expected)
}

/// Pure policy classifier for an already-canonicalized absolute path.
///
/// Exposed for cross-platform unit testing (allows Linux tests to exercise
/// Windows root and system-directory rules directly).
pub(crate) fn classify_canonical_workspace_path(
    canonical_str: &str,
    os: WorkspaceOs,
    canonical_home: Option<&str>,
) -> Result<(), WorkspaceCwdError> {
    let windows = os.is_windows();
    let Some((drive, segs)) = split_normalized_components(canonical_str, windows) else {
        return Err(WorkspaceCwdError::InvalidPath);
    };

    // 1. Refuse filesystem roots (`/` or `C:\`).
    if segs.is_empty() {
        return Err(WorkspaceCwdError::FilesystemRoot);
    }

    // 2. Refuse sensitive repository/credential path components anywhere.
    if segs.iter().any(|s| {
        s.eq_ignore_ascii_case(".git")
            || s.eq_ignore_ascii_case(".ssh")
            || s.eq_ignore_ascii_case(".gnupg")
    }) {
        return Err(WorkspaceCwdError::SensitiveDirectory);
    }

    // 3. Refuse the user's home directory itself and sensitive credential subdirs under it.
    if let Some(home_raw) = canonical_home
        && let Some((home_drive, home_segs)) = split_normalized_components(home_raw, windows) {
            let same_root = drive == home_drive;
            let same_len = segs.len() == home_segs.len();
            let starts_with_home = same_root
                && segs.len() >= home_segs.len()
                && segs.iter().zip(home_segs.iter()).all(|(a, b)| {
                    if windows {
                        a.eq_ignore_ascii_case(b)
                    } else {
                        a == b
                    }
                });
            if starts_with_home {
                if same_len {
                    return Err(WorkspaceCwdError::HomeDirectory);
                }
                let rel = &segs[home_segs.len()..];
                if let Some(first) = rel.first() {
                    if matches!(
                        first.to_ascii_lowercase().as_str(),
                        ".ssh" | ".gnupg" | ".aws" | ".kube" | ".docker" | ".config"
                    ) {
                        return Err(WorkspaceCwdError::SensitiveDirectory);
                    }
                    if os == WorkspaceOs::MacOs && first.eq_ignore_ascii_case("library") {
                        return Err(WorkspaceCwdError::SensitiveDirectory);
                    }
                }
                if windows
                    && (segments_equal_ci(rel, &["appdata"])
                        || segments_equal_ci(rel, &["appdata", "local"])
                        || segments_equal_ci(rel, &["appdata", "roaming"])
                        || segments_equal_ci(rel, &["appdata", "local", "temp"]))
                {
                    return Err(WorkspaceCwdError::SensitiveDirectory);
                }
            }
        }

    // 4. Refuse OS system directories (and their descendants) plus broad top-level mount roots.
    if windows {
        const WIN_SENSITIVE_PREFIXES: &[&[&str]] = &[
            &["windows"],
            &["program files"],
            &["program files (x86)"],
            &["programdata"],
            &["system volume information"],
            &["$recycle.bin"],
            &["recovery"],
            &["perflogs"],
        ];
        if WIN_SENSITIVE_PREFIXES
            .iter()
            .any(|prefix| segments_have_prefix_ci(&segs, prefix))
        {
            return Err(WorkspaceCwdError::SensitiveDirectory);
        }
        if segments_equal_ci(&segs, &["users"]) {
            return Err(WorkspaceCwdError::SensitiveDirectory);
        }
    } else {
        const UNIX_SENSITIVE_PREFIXES: &[&[&str]] = &[
            &["etc"],
            &["private", "etc"],
            &["proc"],
            &["sys"],
            &["dev"],
            &["boot"],
            &["root"],
            &["private", "var", "root"],
            &["bin"],
            &["sbin"],
            &["lib"],
            &["lib32"],
            &["lib64"],
            &["libx32"],
            &["usr"],
            &["run"],
            &["var", "run"],
            &["private", "var", "run"],
            &["var", "db"],
            &["private", "var", "db"],
            &["var", "lib"],
            &["var", "log"],
            &["var", "spool"],
            &["private", "var", "log"],
            &["private", "var", "spool"],
            &["private", "var", "vm"],
        ];
        if UNIX_SENSITIVE_PREFIXES
            .iter()
            .any(|prefix| segments_have_prefix_ci(&segs, prefix))
        {
            return Err(WorkspaceCwdError::SensitiveDirectory);
        }

        const MACOS_SENSITIVE_PREFIXES: &[&[&str]] = &[
            &["system"],
            &["library"],
            &["applications"],
        ];
        if os == WorkspaceOs::MacOs
            && MACOS_SENSITIVE_PREFIXES
                .iter()
                .any(|prefix| segments_have_prefix_ci(&segs, prefix))
        {
            return Err(WorkspaceCwdError::SensitiveDirectory);
        }

        const UNIX_EXACT_BLOCKED: &[&[&str]] = &[
            &["home"],
            &["users"],
            &["volumes"],
            &["mnt"],
            &["media"],
            &["var"],
            &["private"],
            &["private", "var"],
            &["tmp"],
            &["private", "tmp"],
            &["opt"],
        ];
        if UNIX_EXACT_BLOCKED
            .iter()
            .any(|exact| segments_equal_ci(&segs, exact))
        {
            return Err(WorkspaceCwdError::SensitiveDirectory);
        }
    }

    Ok(())
}

fn check_raw_syntax(raw: &str) -> Result<&str, WorkspaceCwdError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_WORKSPACE_CWD_BYTES
        || trimmed.contains('\0')
        || trimmed.chars().any(char::is_control)
        || looks_like_raw_secret_token(trimmed)
    {
        return Err(WorkspaceCwdError::InvalidPath);
    }
    if is_unc_path(trimmed) {
        return Err(WorkspaceCwdError::InvalidPath);
    }
    if trimmed.starts_with('~') {
        return Err(WorkspaceCwdError::RelativePath);
    }
    if !Path::new(trimmed).is_absolute() {
        return Err(WorkspaceCwdError::RelativePath);
    }
    Ok(trimmed)
}

/// Validate a workspace directory path with an explicitly supplied home directory
/// (used by tests to avoid mutating process `HOME`/`USERPROFILE`).
pub(crate) fn validate_workspace_cwd_with_home(
    raw: &str,
    home_dir: Option<&Path>,
) -> Result<PathBuf, WorkspaceCwdError> {
    let trimmed = check_raw_syntax(raw)?;
    let candidate = Path::new(trimmed);

    let canonical_raw = match std::fs::canonicalize(candidate) {
        Ok(path) => path,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(WorkspaceCwdError::NotFound);
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotADirectory => {
            return Err(WorkspaceCwdError::NotADirectory);
        }
        Err(_) => {
            return match std::fs::symlink_metadata(candidate) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    Err(WorkspaceCwdError::NotFound)
                }
                Ok(meta) if !meta.is_dir() && !meta.file_type().is_symlink() => {
                    Err(WorkspaceCwdError::NotADirectory)
                }
                _ => Err(WorkspaceCwdError::InvalidPath),
            };
        }
    };

    let canonical = strip_windows_verbatim_prefix(canonical_raw);
    let meta = std::fs::metadata(&canonical).map_err(|_| WorkspaceCwdError::NotFound)?;
    if !meta.is_dir() {
        return Err(WorkspaceCwdError::NotADirectory);
    }

    if canonical.parent().is_none() {
        return Err(WorkspaceCwdError::FilesystemRoot);
    }

    let canon_home = home_dir.map(|h| {
        std::fs::canonicalize(h)
            .map(strip_windows_verbatim_prefix)
            .unwrap_or_else(|_| h.to_path_buf())
    });
    let canon_str = canonical.to_string_lossy();
    let canon_home_str = canon_home
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned());
    classify_canonical_workspace_path(&canon_str, WorkspaceOs::current(), canon_home_str.as_deref())?;

    Ok(canonical)
}

/// Strictly validate `raw` as an existing, absolute, canonical, non-root,
/// non-home, non-sensitive workspace directory.
pub fn validate_workspace_cwd(raw: &str) -> Result<PathBuf, WorkspaceCwdError> {
    let home = current_home_dir();
    validate_workspace_cwd_with_home(raw, home.as_deref())
}

/// Validate a persisted `workspaceCwd` loaded from `settings.json`.
///
/// Rejects malformed, relative, root, home, file, and sensitive-directory
/// values fail-closed. If a previously valid, non-sensitive directory has been
/// deleted on disk since it was saved, returns `Ok(None)` so the operator is
/// not locked out of settings and can pick a new directory.
pub(crate) fn validate_workspace_cwd_on_load(raw: &str) -> Result<Option<String>, WorkspaceCwdError> {
    let trimmed = check_raw_syntax(raw)?;
    match validate_workspace_cwd(trimmed) {
        Ok(canon) => Ok(Some(canon.to_string_lossy().into_owned())),
        Err(WorkspaceCwdError::NotFound) => {
            // Even when absent on disk, refuse paths targeting roots/home/sensitive dirs.
            let home = current_home_dir();
            let canon_home = home.as_deref().map(|h| {
                std::fs::canonicalize(h)
                    .map(strip_windows_verbatim_prefix)
                    .unwrap_or_else(|_| h.to_path_buf())
            });
            let canon_home_str = canon_home
                .as_ref()
                .map(|p| p.to_string_lossy().into_owned());
            classify_canonical_workspace_path(trimmed, WorkspaceOs::current(), canon_home_str.as_deref())?;
            Ok(None)
        }
        Err(other) => Err(other),
    }
}

fn default_process_cwd() -> PathBuf {
    let raw = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    std::fs::canonicalize(&raw)
        .map(strip_windows_verbatim_prefix)
        .unwrap_or(raw)
}

/// Resolve effective workspace `(cwd, source)` with strict precedence:
/// `NOUS_HARNESS_CWD` env > project setting > global setting > fallback/default.
pub(crate) fn resolve_workspace_cwd_with_env<F>(
    global: &GlobalSettings,
    project_id: Option<&str>,
    fallback_cwd: Option<&Path>,
    mut env_lookup: F,
) -> (PathBuf, WorkspaceCwdSource)
where
    F: FnMut(&str) -> Option<String>,
{
    if let Some(raw_env) = env_lookup(WORKSPACE_CWD_ENV_VAR) {
        let trimmed = raw_env.trim();
        if !trimmed.is_empty()
            && let Ok(canon) = validate_workspace_cwd(trimmed) {
                return (canon, WorkspaceCwdSource::Env);
            }
    }

    if let Some(pid) = project_id
        && let Some(proj_cwd) = global
            .projects
            .get(pid)
            .and_then(|proj| proj.workspace_cwd.as_deref())
            && let Ok(canon) = validate_workspace_cwd(proj_cwd) {
                return (canon, WorkspaceCwdSource::Settings);
            }

    if let Some(global_cwd) = global.workspace_cwd.as_deref()
        && let Ok(canon) = validate_workspace_cwd(global_cwd) {
            return (canon, WorkspaceCwdSource::Settings);
        }

    let fallback = fallback_cwd
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| {
            std::fs::canonicalize(p)
                .map(strip_windows_verbatim_prefix)
                .unwrap_or_else(|_| p.to_path_buf())
        })
        .unwrap_or_else(default_process_cwd);
    (fallback, WorkspaceCwdSource::Default)
}

/// Compute initial `rt.meta.cwd` when `AcpRuntime::with_stores` starts up.
pub(in crate::acp) fn resolve_startup_workspace_cwd(
    settings_store: &SettingsStore,
    project_id: Option<&str>,
) -> PathBuf {
    let global = settings_store.load().unwrap_or_default();
    resolve_workspace_cwd_with_env(&global, project_id, None, |k| std::env::var(k).ok()).0
}

pub(in crate::acp) struct SettingsSnapshot {
    pub(in crate::acp) existed: bool,
    pub(in crate::acp) global: GlobalSettings,
}

pub(in crate::acp) fn snapshot_settings(
    store: &SettingsStore,
) -> Result<SettingsSnapshot, SettingsError> {
    let existed = std::fs::symlink_metadata(store.path()).is_ok();
    let global = store.load()?;
    Ok(SettingsSnapshot { existed, global })
}

pub(in crate::acp) fn restore_settings_snapshot(
    store: &SettingsStore,
    snapshot: &SettingsSnapshot,
) {
    if snapshot.existed {
        let _ = store.save(&snapshot.global);
    } else {
        let _ = std::fs::remove_file(store.path());
    }
}

fn map_settings_write_error(err: SettingsError) -> WorkspaceCwdError {
    match err {
        SettingsError::InvalidWorkspaceCwd(reason) => reason,
        SettingsError::InvalidProjectId => WorkspaceCwdError::InvalidProjectId,
        SettingsError::RawSecretRejected(_) => WorkspaceCwdError::InvalidPath,
        _ => WorkspaceCwdError::SettingsIoFailed,
    }
}

impl AcpRuntime {
    pub fn get_workspace_cwd(&self, project_id: Option<&str>) -> Result<WorkspaceCwdDto, Refusal> {
        self.get_workspace_cwd_with_env(project_id, |k| std::env::var(k).ok())
    }

    pub(in crate::acp) fn get_workspace_cwd_with_env<F>(
        &self,
        project_id: Option<&str>,
        env_lookup: F,
    ) -> Result<WorkspaceCwdDto, Refusal>
    where
        F: FnMut(&str) -> Option<String>,
    {
        if self.shared.is_poisoned() {
            return Err(Refusal::HostUnavailable);
        }
        if let Some(pid) = project_id
            && !is_valid_project_id(pid) {
                return Err(Refusal::InvalidRequest);
            }
        let (runtime_cwd, bound_project) = {
            let rt = self
                .shared
                .lock_runtime()
                .map_err(|_| Refusal::HostUnavailable)?;
            (rt.meta.cwd.clone(), rt.meta.project_id.clone())
        };
        let effective_project = project_id.or(bound_project.as_deref());
        let global = self
            .shared
            .settings_store
            .load()
            .map_err(|_| Refusal::InvalidRequest)?;
        let (cwd, source) = resolve_workspace_cwd_with_env(
            &global,
            effective_project,
            Some(&runtime_cwd),
            env_lookup,
        );
        Ok(WorkspaceCwdDto {
            cwd: cwd.to_string_lossy().into_owned(),
            source,
        })
    }

    /// Shared runtime-state commit helper used by `set_workspace_cwd_with_env`
    /// (both normal and `NOUS_HARNESS_CWD` branches) and
    /// `sync_workspace_cwd_from_settings`.
    ///
    /// Lock rank: `1. runtime -> 2. policy`. Never holds locks across disk I/O
    /// or `stop_child`. Returns `Ok(true)` when the caller must stop the idle
    /// child outside locks, `Ok(false)` when no child stop is needed, or
    /// `Err(WorkspaceCwdError::ThreadRunning)` if any thread is active.
    fn commit_workspace_cwd_transition(
        &self,
        target_cwd: PathBuf,
        stop_on_same_cwd: bool,
    ) -> Result<bool, WorkspaceCwdError> {
        let mut rt = self
            .shared
            .lock_runtime()
            .map_err(|_| WorkspaceCwdError::HostUnavailable)?;
        if rt
            .threads
            .iter()
            .any(|thread| thread.status == "running" || thread.loading_session)
        {
            return Err(WorkspaceCwdError::ThreadRunning);
        }
        let changed = rt.meta.cwd != target_cwd;
        if changed {
            // Lock rank: 1. runtime -> 2. policy. Acquire before mutating `rt`
            // so a poisoned policy lock fails closed without partial mutation.
            let mut policy = self
                .shared
                .lock_policy()
                .map_err(|_| WorkspaceCwdError::HostUnavailable)?;
            rt.meta.cwd = target_cwd;
            rt.meta.ready = false;
            rt.meta.reason = None;
            rt.threads.clear();
            rt.turn_states.clear();
            rt.thread_active_sources.clear();
            rt.thread_handoff_summaries.clear();
            rt.thread_task_ids.clear();
            rt.meta.models.clear();
            policy.thread_fallback_states.clear();
            return Ok(true);
        }
        if stop_on_same_cwd {
            rt.meta.ready = false;
            rt.meta.reason = None;
            crate::acp::turn_watchdog::mark_all_threads_for_session_recovery_in_rt(&mut rt);
            return Ok(true);
        }
        Ok(false)
    }

    pub fn set_workspace_cwd(
        &self,
        path: &str,
        project_id: Option<&str>,
    ) -> Result<WorkspaceCwdDto, WorkspaceCwdError> {
        self.set_workspace_cwd_with_env(path, project_id, |k| std::env::var(k).ok())
    }

    pub(in crate::acp) fn set_workspace_cwd_with_env<F>(
        &self,
        path: &str,
        project_id: Option<&str>,
        env_lookup: F,
    ) -> Result<WorkspaceCwdDto, WorkspaceCwdError>
    where
        F: FnMut(&str) -> Option<String>,
    {
        self.set_workspace_cwd_with_env_and_hook(path, project_id, env_lookup, || {})
    }

    pub(in crate::acp) fn set_workspace_cwd_with_env_and_hook<F, H>(
        &self,
        path: &str,
        project_id: Option<&str>,
        mut env_lookup: F,
        before_commit_hook: H,
    ) -> Result<WorkspaceCwdDto, WorkspaceCwdError>
    where
        F: FnMut(&str) -> Option<String>,
        H: FnOnce(),
    {
        if self.shared.is_poisoned() {
            return Err(WorkspaceCwdError::HostUnavailable);
        }
        if let Some(pid) = project_id
            && !is_valid_project_id(pid) {
                return Err(WorkspaceCwdError::InvalidProjectId);
            }
        let bound_project = {
            let rt = self
                .shared
                .lock_runtime()
                .map_err(|_| WorkspaceCwdError::HostUnavailable)?;
            if rt
                .threads
                .iter()
                .any(|thread| thread.status == "running" || thread.loading_session)
            {
                return Err(WorkspaceCwdError::ThreadRunning);
            }
            rt.meta.project_id.clone()
        };

        let canonical = validate_workspace_cwd(path)?;
        let canonical_str = canonical.to_string_lossy().into_owned();

        let applies_to_runtime = project_id.is_none()
            || bound_project.is_none()
            || project_id == bound_project.as_deref();

        // Snapshot prior settings before writing so a TOCTOU refusal during
        // runtime commit restores `settings.json` cleanly and keeps
        // `acp_get_workspace_cwd` synchronized with `rt.meta.cwd`.
        let prev_snapshot =
            snapshot_settings(&self.shared.settings_store).map_err(map_settings_write_error)?;

        let clear_bound_project_override = if project_id.is_none() {
            bound_project.as_deref()
        } else {
            None
        };
        let _updated_global = self
            .shared
            .settings_store
            .set_workspace_cwd(&canonical_str, project_id, clear_bound_project_override)
            .map_err(map_settings_write_error)?;

        before_commit_hook();

        // `NOUS_HARNESS_CWD` always wins over persisted settings when non-empty and valid.
        let env_canon = env_lookup(WORKSPACE_CWD_ENV_VAR)
            .map(|raw| raw.trim().to_string())
            .filter(|trimmed| !trimmed.is_empty())
            .and_then(|trimmed| validate_workspace_cwd(&trimmed).ok());

        let (target_cwd, stop_on_same_cwd, response) = if let Some(env_dir) = env_canon {
            let env_str = env_dir.to_string_lossy().into_owned();
            (
                env_dir,
                false,
                WorkspaceCwdDto {
                    cwd: env_str,
                    source: WorkspaceCwdSource::Env,
                },
            )
        } else {
            (
                canonical,
                true,
                WorkspaceCwdDto {
                    cwd: canonical_str,
                    source: WorkspaceCwdSource::Settings,
                },
            )
        };

        if applies_to_runtime {
            match self.commit_workspace_cwd_transition(target_cwd, stop_on_same_cwd) {
                Ok(should_stop) => {
                    if should_stop {
                        self.stop_child(Duration::from_secs(2));
                    }
                }
                Err(err) => {
                    restore_settings_snapshot(&self.shared.settings_store, &prev_snapshot);
                    return Err(err);
                }
            }
        }

        Ok(response)
    }

    pub(in crate::acp) fn sync_workspace_cwd_from_settings(&self, global: &GlobalSettings) {
        let _ = self.sync_workspace_cwd_from_settings_for_project(global, None, false);
    }

    pub(in crate::acp) fn sync_workspace_cwd_from_settings_for_project(
        &self,
        global: &GlobalSettings,
        project_id: Option<&str>,
        preserve_current_when_unset: bool,
    ) -> Result<(), WorkspaceCwdError> {
        self.sync_workspace_cwd_from_settings_with_env(
            global,
            project_id,
            preserve_current_when_unset,
            |k| std::env::var(k).ok(),
        )
    }

    pub(in crate::acp) fn sync_workspace_cwd_from_settings_with_env<F>(
        &self,
        global: &GlobalSettings,
        project_id: Option<&str>,
        preserve_current_when_unset: bool,
        env_lookup: F,
    ) -> Result<(), WorkspaceCwdError>
    where
        F: FnMut(&str) -> Option<String>,
    {
        if self.shared.is_poisoned() {
            return Err(WorkspaceCwdError::HostUnavailable);
        }
        let (bound_project, cur_cwd) = {
            let rt = self
                .shared
                .lock_runtime()
                .map_err(|_| WorkspaceCwdError::HostUnavailable)?;
            (rt.meta.project_id.clone(), rt.meta.cwd.clone())
        };
        let effective_project = bound_project.as_deref().or(project_id);
        let fallback_cwd = if preserve_current_when_unset {
            Some(cur_cwd.as_path())
        } else {
            None
        };
        let (next_cwd, _) =
            resolve_workspace_cwd_with_env(global, effective_project, fallback_cwd, env_lookup);
        if self.commit_workspace_cwd_transition(next_cwd, false)? {
            self.stop_child(Duration::from_secs(2));
        }
        Ok(())
    }
}
