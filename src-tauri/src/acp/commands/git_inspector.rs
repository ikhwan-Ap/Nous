// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Drop-in operator-window Tauri IPC commands for hardened local Git inspection
//! (Channel 1 transient snapshots & file diffs) and bounded Commit SHA recording
//! (Channel 2 `tool_completed` observation).
//!
//! Auto-discovered and registered by `src-tauri/build.rs` (`discover_acp_command_modules`).
//!
//! Security invariants (`Item 6` + Two-Channel Data Law):
//! - Workspace root isolation: verifies `cwd/.git` exists (directory or worktree
//!   file, never a symlink), clears inherited `GIT_*` / `XDG_CONFIG_HOME` env
//!   overrides, sets `GIT_CEILING_DIRECTORIES` to `cwd.parent()`, and isolates
//!   config/attributes with `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=<null>`,
//!   and `GIT_ATTR_NOSYSTEM=1`.
//! - Zero untrusted command execution: passes `--no-lazy-fetch` (`GIT_NO_LAZY_FETCH=1`),
//!   neutralizes `core.fsmonitor`, `core.hooksPath`, `core.attributesFile`,
//!   `core.pager`, `core.sshCommand`, `core.askPass`, `core.editor`, `core.gitProxy`,
//!   `credential.helper`, `gpg.program`, `diff.external`, and `protocol.allow`, plus
//!   `GIT_SSH=false`, `GIT_SSH_COMMAND=false`, `GIT_ASKPASS=echo`, `SSH_ASKPASS=false`.
//! - Dynamic local/included config audit: safely enumerates effective local +
//!   `[include]`/`[includeIf]` config keys via `git config --includes --name-only --null --list`
//!   and neutralizes every discovered `filter.<name>.{clean,smudge,process,required}`,
//!   `diff.<name>.{command,textconv,cachetextconv}`, `protocol.<name>.allow`,
//!   `credential.<name>.helper`, `gpg.<fmt>.program`, and `remote.<name>.{promisor,uploadpack,proxy}`
//!   key (failing closed if any dangerous key cannot be neutralized or sets `core.worktree`).
//! - Every `diff` and `log` invocation explicitly passes `--no-ext-diff --no-textconv`.
//! - Leading-dash paths, directory targets, multi-file diffs, paths/symlinks escaping
//!   `cwd`, and sensitive filenames (`.env*`, `*.pem`, `*.key`, `id_rsa*`, `*secret*`,
//!   `*credentials*`, `.git/*`, keystores) are refused fail-closed.
//! - Diff bytes, branch names, commit subjects, and file paths stay strictly in
//!   transient Channel 1 RAM/IPC; `acp_record_git_sha` emits only the closed
//!   Channel 2 metadata body.

use crate::acp::commands::operator_window;
use crate::acp::permissions::{
    classify_workspace_path, is_sensitive_workspace_path, WorkspacePathCheck,
};
use crate::acp::protocol::{clip, is_forbidden_control_or_format_char};
use crate::acp::{usable_id, AcpReply, AcpRuntime, HOST_STATE_POISONED};
use crate::contract::Refusal;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::State;

const GIT_CMD_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_DIFF_BYTES: usize = 64 * 1024;
const MAX_STATUS_BYTES: usize = 256 * 1024;
const MAX_CONFIG_ENUM_BYTES: usize = 256 * 1024;
const MAX_STDERR_BYTES: usize = 8 * 1024;
const MAX_CHANGED_FILES: usize = 200;
const MAX_SENSITIVE_CHANGED_FILES: usize = 64;
const MAX_AHEAD_COMMITS: usize = 10;
const MAX_PATH_LEN: usize = 240;
const MAX_RECORDED_FILES_COUNT: usize = 10_000;
const MAX_DYNAMIC_OVERRIDES: usize = 256;

#[cfg(windows)]
const NULL_DEVICE: &str = "NUL";
#[cfg(not(windows))]
const NULL_DEVICE: &str = "/dev/null";

const INHERITED_GIT_ENVS_TO_CLEAR: &[&str] = &[
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_EXEC_PATH",
    "GIT_CONFIG",
    "GIT_CONFIG_SYSTEM",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
    "GIT_EXTERNAL_DIFF",
    "GIT_DIFF_OPTS",
    "GIT_REPLACE_REF_BASE",
    "GIT_GRAFT_FILE",
    "GIT_SEQUENCE_EDITOR",
    "GIT_EDITOR",
    "GIT_PROXY_COMMAND",
    "XDG_CONFIG_HOME",
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitSummaryDto {
    pub sha: String,
    pub short_sha: String,
    pub subject: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitChangedFileDto {
    pub path: String,
    pub status: String,
    pub additions: u32,
    pub deletions: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitSnapshotDto {
    pub branch: String,
    pub base_sha: Option<String>,
    pub head_sha: Option<String>,
    pub ahead_commits: Vec<GitCommitSummaryDto>,
    pub changed_files: Vec<GitChangedFileDto>,
    #[serde(default)]
    pub sensitive_changed_files: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileDiffDto {
    pub path: String,
    pub diff: String,
    pub additions: u32,
    pub deletions: u32,
    pub truncated: bool,
}

#[derive(Debug)]
struct GitRunOutput {
    success: bool,
    stdout: String,
    truncated: bool,
}

fn validate_git_workspace_root(cwd: &Path) -> Result<PathBuf, &'static str> {
    let cwd_meta = std::fs::symlink_metadata(cwd).map_err(|_| "not_a_git_workspace")?;
    if !cwd_meta.is_dir() && !cwd_meta.file_type().is_symlink() {
        return Err("not_a_git_workspace");
    }
    let canon_cwd = std::fs::canonicalize(cwd).map_err(|_| "not_a_git_workspace")?;
    if !canon_cwd.is_dir() {
        return Err("not_a_git_workspace");
    }
    let dot_git = canon_cwd.join(".git");
    let dot_git_meta = std::fs::symlink_metadata(&dot_git).map_err(|_| "not_a_git_workspace")?;
    if dot_git_meta.file_type().is_symlink()
        || (!dot_git_meta.is_dir() && !dot_git_meta.is_file())
    {
        return Err("not_a_git_workspace");
    }
    Ok(canon_cwd)
}

fn apply_isolated_git_env(cmd: &mut Command, cwd: &Path) {
    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for var in INHERITED_GIT_ENVS_TO_CLEAR {
        cmd.env_remove(var);
    }
    cmd.env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", NULL_DEVICE)
        .env("GIT_ATTR_NOSYSTEM", "1")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        .env("GIT_SSH_COMMAND", "false")
        .env("GIT_SSH", "false")
        .env("GIT_ASKPASS", "echo")
        .env("SSH_ASKPASS", "false")
        .env("SSH_ASKPASS_REQUIRE", "never");

    let ceiling = std::fs::canonicalize(cwd)
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .or_else(|| cwd.parent().map(Path::to_path_buf));
    if let Some(parent) = ceiling {
        cmd.env("GIT_CEILING_DIRECTORIES", parent);
    }
}

/// Build a hardened `git` command with isolated environment, ceiling directory,
/// `--no-lazy-fetch`, and static overrides that prevent untrusted hooks,
/// fsmonitors, external diff drivers, attributes, SSH helpers, askpass,
/// credential helpers, GPG programs, pagers, and network protocols.
pub fn hardened_git(cwd: &Path) -> Command {
    let mut cmd = Command::new("git");
    apply_isolated_git_env(&mut cmd, cwd);
    let hooks_override = format!("core.hooksPath={NULL_DEVICE}");
    let attrs_override = format!("core.attributesFile={NULL_DEVICE}");
    cmd.args([
        "--no-lazy-fetch",
        "-c",
        "core.fsmonitor=false",
        "-c",
        &hooks_override,
        "-c",
        &attrs_override,
        "-c",
        "core.pager=cat",
        "-c",
        "core.quotePath=false",
        "-c",
        "core.sshCommand=false",
        "-c",
        "core.askPass=false",
        "-c",
        "core.editor=false",
        "-c",
        "core.gitProxy=false",
        "-c",
        "credential.helper=",
        "-c",
        "gpg.program=false",
        "-c",
        "diff.external=",
        "-c",
        "protocol.allow=never",
        "-c",
        "protocol.ext.allow=never",
        "-c",
        "protocol.file.allow=never",
        "-c",
        "protocol.ssh.allow=never",
        "-c",
        "protocol.http.allow=never",
        "-c",
        "protocol.https.allow=never",
        "-c",
        "protocol.git.allow=never",
    ]);
    cmd
}

fn read_bounded<R: Read>(mut reader: R, limit: usize) -> (Vec<u8>, bool) {
    let mut buf = Vec::with_capacity(limit.min(8 * 1024));
    let mut chunk = [0u8; 4096];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if buf.len() < limit {
                    let take = (limit - buf.len()).min(n);
                    buf.extend_from_slice(&chunk[..take]);
                    if take < n {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    (buf, truncated)
}

fn run_command_bounded(
    mut cmd: Command,
    timeout: Duration,
    max_stdout_bytes: usize,
) -> Result<(bool, Vec<u8>, bool), &'static str> {
    let mut child = cmd.spawn().map_err(|_| "git_spawn_failed")?;

    let stdout_handle = child
        .stdout
        .take()
        .map(|s| std::thread::spawn(move || read_bounded(s, max_stdout_bytes)));
    let stderr_handle = child
        .stderr
        .take()
        .map(|s| std::thread::spawn(move || read_bounded(s, MAX_STDERR_BYTES)));

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };

    let Some(exit_status) = status else {
        drop(stdout_handle);
        drop(stderr_handle);
        return Err("git_timeout");
    };

    let (stdout_bytes, truncated) = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_else(|| (Vec::new(), false));
    let _ = stderr_handle.and_then(|h| h.join().ok());

    Ok((exit_status.success(), stdout_bytes, truncated))
}

fn safe_override_subsection(subsection: &str) -> Result<&str, &'static str> {
    if subsection.is_empty()
        || subsection.len() > 160
        || subsection.contains('=')
        || subsection.contains('\0')
        || subsection.chars().any(is_forbidden_control_or_format_char)
    {
        return Err("untrusted_git_config");
    }
    Ok(subsection)
}

fn split_three_level_key(key: &str) -> Option<(&str, &str, &str)> {
    let first_dot = key.find('.')?;
    let last_dot = key.rfind('.')?;
    if first_dot >= last_dot {
        return None;
    }
    let section = &key[..first_dot];
    let subsection = &key[first_dot + 1..last_dot];
    let var = &key[last_dot + 1..];
    Some((section, subsection, var))
}

/// Enumerate effective local/worktree/included Git config keys (without running
/// hooks, filters, fsmonitors, or network helpers) and build `-c` neutralization
/// overrides for every discovered `filter.*`, `diff.*`, `protocol.*`,
/// `credential.*`, `gpg.*`, and `remote.*` execution/fetch vector.
///
/// Fails closed with `Err("untrusted_git_config")` if enumeration fails,
/// truncates, encounters `core.worktree` / `uploadpack.packobjectshook`, or
/// discovers a dangerous subsection that cannot be overridden via `-c key=val`.
fn collect_dynamic_config_overrides(cwd: &Path) -> Result<Vec<String>, &'static str> {
    let mut cmd = Command::new("git");
    apply_isolated_git_env(&mut cmd, cwd);
    let hooks_override = format!("core.hooksPath={NULL_DEVICE}");
    cmd.args([
        "--no-lazy-fetch",
        "-c",
        "core.fsmonitor=false",
        "-c",
        &hooks_override,
        "config",
        "--includes",
        "--name-only",
        "--null",
        "--list",
    ]);

    let (success, raw_bytes, truncated) =
        run_command_bounded(cmd, GIT_CMD_TIMEOUT, MAX_CONFIG_ENUM_BYTES)?;
    if !success || truncated {
        return Err("untrusted_git_config");
    }

    let mut overrides: BTreeSet<String> = BTreeSet::new();
    for raw_key in raw_bytes.split(|&b| b == 0) {
        if raw_key.is_empty() {
            continue;
        }
        let Ok(key) = std::str::from_utf8(raw_key) else {
            return Err("untrusted_git_config");
        };
        let key_lower = key.to_ascii_lowercase();
        if matches!(
            key_lower.as_str(),
            "core.worktree" | "uploadpack.packobjectshook"
        ) {
            return Err("untrusted_git_config");
        }

        let Some((section_raw, subsection, var_raw)) = split_three_level_key(key) else {
            continue;
        };
        let section = section_raw.to_ascii_lowercase();
        let var = var_raw.to_ascii_lowercase();

        match (section.as_str(), var.as_str()) {
            ("filter", "clean" | "smudge" | "process" | "required") => {
                let sub = safe_override_subsection(subsection)?;
                overrides.insert(format!("filter.{sub}.clean="));
                overrides.insert(format!("filter.{sub}.smudge="));
                overrides.insert(format!("filter.{sub}.process="));
                overrides.insert(format!("filter.{sub}.required=false"));
            }
            ("diff", "command" | "textconv" | "cachetextconv" | "external") => {
                let sub = safe_override_subsection(subsection)?;
                overrides.insert(format!("diff.{sub}.command="));
                overrides.insert(format!("diff.{sub}.textconv="));
                overrides.insert(format!("diff.{sub}.cachetextconv=false"));
            }
            ("protocol", "allow") => {
                let sub = safe_override_subsection(subsection)?;
                overrides.insert(format!("protocol.{sub}.allow=never"));
            }
            ("credential", "helper" | "askpass") => {
                let sub = safe_override_subsection(subsection)?;
                overrides.insert(format!("credential.{sub}.helper="));
            }
            ("gpg", "program") => {
                let sub = safe_override_subsection(subsection)?;
                overrides.insert(format!("gpg.{sub}.program=false"));
            }
            ("remote", "promisor" | "uploadpack" | "receivepack" | "proxy") => {
                let sub = safe_override_subsection(subsection)?;
                overrides.insert(format!("remote.{sub}.promisor=false"));
                overrides.insert(format!("remote.{sub}.uploadpack=false"));
                overrides.insert(format!("remote.{sub}.proxy="));
            }
            ("http", "proxy" | "cookiefile") => {
                let sub = safe_override_subsection(subsection)?;
                overrides.insert(format!("http.{sub}.proxy="));
            }
            _ => {}
        }

        if overrides.len() > MAX_DYNAMIC_OVERRIDES {
            return Err("untrusted_git_config");
        }
    }

    Ok(overrides.into_iter().collect())
}

fn run_hardened_git_with_overrides(
    cwd: &Path,
    dynamic_overrides: &[String],
    args: &[&str],
    timeout: Duration,
    max_stdout_bytes: usize,
) -> Result<GitRunOutput, &'static str> {
    let mut cmd = hardened_git(cwd);
    for entry in dynamic_overrides {
        cmd.arg("-c").arg(entry);
    }
    cmd.args(args);

    let (success, stdout_bytes, truncated) = run_command_bounded(cmd, timeout, max_stdout_bytes)?;
    let stdout = String::from_utf8_lossy(&stdout_bytes).into_owned();
    Ok(GitRunOutput {
        success,
        stdout,
        truncated,
    })
}

fn valid_sha40(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.len() == 40 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(trimmed.to_ascii_lowercase())
    } else {
        None
    }
}

fn sanitize_single_line(raw: &str, max_chars: usize) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !is_forbidden_control_or_format_char(*c))
        .collect();
    clip(cleaned.trim(), max_chars)
}

fn has_windows_drive_prefix(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

/// Returns true when a workspace-relative path matches high-signal sensitive
/// credential/hook file patterns (`.env*`, `.git/hooks/*`, `*.pem`, `*.key`,
/// `.npmrc`, `.pypirc`, `.netrc`, SSH private keys, and keystores) that should
/// be flagged in `GitSnapshotDto::sensitive_changed_files` (`OQ-3`).
pub(in crate::acp) fn is_flagged_sensitive_changed_path(relative: &str) -> bool {
    let norm = relative.trim().replace('\\', "/");
    if norm.is_empty() {
        return false;
    }
    let lower_full = norm.to_ascii_lowercase();
    if lower_full.starts_with(".git/hooks/") || lower_full.contains("/.git/hooks/") {
        return true;
    }
    norm.split('/')
        .filter(|seg| !seg.is_empty() && *seg != ".")
        .any(|seg| {
            let lower = seg.trim().to_ascii_lowercase();
            matches!(lower.as_str(), ".npmrc" | ".pypirc" | ".netrc")
                || lower.starts_with(".env")
                || lower.starts_with("id_rsa")
                || lower.starts_with("id_ed25519")
                || lower.starts_with("id_ecdsa")
                || lower.ends_with(".pem")
                || lower.ends_with(".key")
                || lower.ends_with(".p12")
                || lower.ends_with(".pfx")
                || lower.ends_with(".jks")
                || lower.ends_with(".keystore")
        })
}

fn validate_flagged_sensitive_relative_path(cwd: &Path, raw_path: &str) -> Option<String> {
    if raw_path.is_empty()
        || raw_path.len() > MAX_PATH_LEN
        || raw_path.contains('\0')
        || raw_path.chars().any(is_forbidden_control_or_format_char)
    {
        return None;
    }
    let trimmed = raw_path.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || trimmed.ends_with('/')
        || trimmed.ends_with('\\')
        || trimmed.starts_with('/')
        || trimmed.starts_with('\\')
        || has_windows_drive_prefix(trimmed)
    {
        return None;
    }
    let normalized_sep = trimmed.replace('\\', "/");
    if normalized_sep.split('/').any(|seg| seg == "..") {
        return None;
    }
    match classify_workspace_path(trimmed, cwd) {
        WorkspacePathCheck::Inside { relative, .. } => {
            if relative.is_empty()
                || relative.len() > MAX_PATH_LEN
                || relative.starts_with('-')
                || relative.chars().any(is_forbidden_control_or_format_char)
            {
                return None;
            }
            is_flagged_sensitive_changed_path(&relative).then_some(relative)
        }
        WorkspacePathCheck::OutsideWorkspace | WorkspacePathCheck::PathEscape => None,
    }
}

/// Detect active (non-`.sample`) hook files inside `<canon_cwd>/.git/hooks/`
/// because `git status --porcelain` never reports mutations inside `.git/`.
/// Never follows a symlinked `.git` or `.git/hooks` directory.
fn scan_active_git_hooks(canon_cwd: &Path, out: &mut BTreeSet<String>) {
    let dot_git = canon_cwd.join(".git");
    let Ok(dot_git_meta) = std::fs::symlink_metadata(&dot_git) else {
        return;
    };
    if dot_git_meta.file_type().is_symlink() || !dot_git_meta.is_dir() {
        return;
    }
    let hooks_dir = dot_git.join("hooks");
    let Ok(hooks_meta) = std::fs::symlink_metadata(&hooks_dir) else {
        return;
    };
    if hooks_meta.file_type().is_symlink() || !hooks_meta.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(&hooks_dir) else {
        return;
    };
    let mut names: BTreeSet<String> = BTreeSet::new();
    for entry in entries.flatten().take(MAX_SENSITIVE_CHANGED_FILES * 4) {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.is_empty()
            || name.len() > 120
            || name.starts_with('.')
            || name.contains('/')
            || name.contains('\\')
            || name.chars().any(is_forbidden_control_or_format_char)
            || name.to_ascii_lowercase().ends_with(".sample")
        {
            continue;
        }
        names.insert(name);
    }
    for name in names {
        if out.len() >= MAX_SENSITIVE_CHANGED_FILES {
            break;
        }
        out.insert(format!(".git/hooks/{name}"));
    }
}

/// Validate a workspace-relative file path for `acp_file_diff` and snapshot filtering.
///
/// Refuses leading `-` BEFORE path resolution (`leading_dash_refused`), rejects
/// directory targets (`directory_refused`), absolute paths, `..` traversal,
/// symlinks escaping `cwd`, control/format characters, and sensitive filenames
/// (`.env*`, `*.pem`, `*.key`, `id_rsa*`, `*secret*`, `*credentials*`, `.git/*`,
/// keystores).
pub fn validate_diff_relative_path(cwd: &Path, relative_path: &str) -> Result<String, &'static str> {
    if relative_path.is_empty()
        || relative_path.len() > MAX_PATH_LEN
        || relative_path.contains('\0')
        || relative_path
            .chars()
            .any(is_forbidden_control_or_format_char)
    {
        return Err("invalid_path");
    }
    if relative_path.starts_with('-') || relative_path.trim_start().starts_with('-') {
        return Err("leading_dash_refused");
    }
    let trimmed = relative_path.trim();
    if trimmed.is_empty() {
        return Err("invalid_path");
    }
    if trimmed.ends_with('/') || trimmed.ends_with('\\') {
        return Err("directory_refused");
    }
    if trimmed.starts_with('/')
        || trimmed.starts_with('\\')
        || has_windows_drive_prefix(trimmed)
    {
        return Err("path_escape");
    }
    let normalized_sep = trimmed.replace('\\', "/");
    if normalized_sep.split('/').any(|seg| seg == "..") {
        return Err("path_escape");
    }

    match classify_workspace_path(trimmed, cwd) {
        WorkspacePathCheck::OutsideWorkspace => Err("outside_workspace"),
        WorkspacePathCheck::PathEscape => Err("path_escape"),
        WorkspacePathCheck::Inside {
            sensitive: true, ..
        } => Err("sensitive_file_refused"),
        WorkspacePathCheck::Inside {
            resolved,
            relative,
            sensitive: false,
        } => {
            if relative.is_empty()
                || relative.len() > MAX_PATH_LEN
                || relative.chars().any(is_forbidden_control_or_format_char)
            {
                return Err("invalid_path");
            }
            if relative.starts_with('-') {
                return Err("leading_dash_refused");
            }
            if is_sensitive_workspace_path(Path::new(&relative)) {
                return Err("sensitive_file_refused");
            }
            if std::fs::symlink_metadata(&resolved).is_ok_and(|meta| meta.is_dir())
                || std::fs::metadata(cwd.join(&relative)).is_ok_and(|meta| meta.is_dir())
            {
                return Err("directory_refused");
            }
            Ok(relative)
        }
    }
}

fn unquote_git_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed[1..trimmed.len() - 1].to_string()
    } else {
        trimmed.to_string()
    }
}

fn header_path_error(cwd: &Path, raw_path: &str, expected_rel: &str) -> &'static str {
    let cleaned = unquote_git_path(raw_path);
    let stripped = cleaned
        .strip_prefix("a/")
        .or_else(|| cleaned.strip_prefix("b/"))
        .unwrap_or(&cleaned);
    if is_sensitive_workspace_path(Path::new(stripped)) {
        return "sensitive_file_refused";
    }
    match validate_diff_relative_path(cwd, stripped) {
        Err("sensitive_file_refused") => "sensitive_file_refused",
        Ok(valid) if valid != expected_rel => "multi_file_diff_refused",
        _ => "invalid_path",
    }
}

/// Validate unified diff headers produced by `git diff` so a directory target
/// (including a deleted tracked directory) or multi-file output can never leak
/// sensitive files or unrelated paths.
fn validate_single_file_diff_output(
    cwd: &Path,
    expected_rel: &str,
    diff: &str,
) -> Result<(), &'static str> {
    if diff.is_empty() {
        return Ok(());
    }
    let expected_git_header = format!("diff --git a/{expected_rel} b/{expected_rel}");
    let expected_old_header = format!("--- a/{expected_rel}");
    let expected_new_header = format!("+++ b/{expected_rel}");
    let mut header_count = 0usize;
    let mut in_header = true;

    for line in diff.lines() {
        if let Some(tail) = line.strip_prefix("diff --git ") {
            header_count += 1;
            in_header = true;
            if header_count > 1 || line != expected_git_header {
                for token in tail.split_whitespace() {
                    let err = header_path_error(cwd, token, expected_rel);
                    if err == "sensitive_file_refused" {
                        return Err("sensitive_file_refused");
                    }
                }
                return Err("multi_file_diff_refused");
            }
            continue;
        }
        if !in_header {
            continue;
        }
        if line.starts_with("@@") {
            in_header = false;
            continue;
        }
        if let Some(rest) = line.strip_prefix("--- ") {
            if line != "--- /dev/null" && line != expected_old_header {
                return Err(header_path_error(cwd, rest, expected_rel));
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("+++ ") {
            if line != "+++ /dev/null" && line != expected_new_header {
                return Err(header_path_error(cwd, rest, expected_rel));
            }
            continue;
        }
        for prefix in ["rename from ", "rename to ", "copy from ", "copy to "] {
            if let Some(rest) = line.strip_prefix(prefix)
                && rest.trim() != expected_rel {
                    return Err(header_path_error(cwd, rest, expected_rel));
                }
        }
    }
    Ok(())
}

fn parse_numstat(stdout: &str) -> HashMap<String, (u32, u32)> {
    let mut map = HashMap::new();
    for line in stdout.lines() {
        let mut parts = line.splitn(3, '\t');
        let Some(add_raw) = parts.next() else {
            continue;
        };
        let Some(del_raw) = parts.next() else {
            continue;
        };
        let Some(path_raw) = parts.next() else {
            continue;
        };
        let path = path_raw.trim();
        if path.is_empty() {
            continue;
        }
        let additions = add_raw.trim().parse::<u32>().unwrap_or(0);
        let deletions = del_raw.trim().parse::<u32>().unwrap_or(0);
        map.insert(path.to_string(), (additions, deletions));
    }
    map
}

fn map_porcelain_status(code: &str) -> &'static str {
    if code == "??" {
        return "untracked";
    }
    if code.contains('D') {
        return "deleted";
    }
    if code.contains('R') || code.contains('C') {
        return "renamed";
    }
    if code.contains('A') {
        return "added";
    }
    "modified"
}

fn parse_porcelain_entry(line: &str) -> Option<(String, &'static str)> {
    if line.len() < 4 {
        return None;
    }
    let bytes = line.as_bytes();
    if bytes[2] != b' ' {
        return None;
    }
    let code = &line[..2];
    let rest = &line[3..];
    let status = map_porcelain_status(code);
    let path_part = if (code.contains('R') || code.contains('C')) && rest.contains(" -> ") {
        rest.rsplit(" -> ").next().unwrap_or(rest)
    } else {
        rest
    };
    let path = unquote_git_path(path_part);
    if path.is_empty() {
        None
    } else {
        Some((path, status))
    }
}

fn parse_log_commits(stdout: &str) -> Vec<GitCommitSummaryDto> {
    let mut out = Vec::new();
    for line in stdout.lines().take(MAX_AHEAD_COMMITS) {
        let mut parts = line.splitn(2, '\t');
        let Some(sha_raw) = parts.next() else {
            continue;
        };
        let Some(sha) = valid_sha40(sha_raw) else {
            continue;
        };
        let subject = sanitize_single_line(parts.next().unwrap_or(""), 120);
        let short_sha = sha[..7].to_string();
        out.push(GitCommitSummaryDto {
            sha,
            short_sha,
            subject,
        });
    }
    out
}

fn count_diff_stats(diff: &str) -> (u32, u32) {
    let mut additions = 0u32;
    let mut deletions = 0u32;
    for line in diff.lines() {
        if line.starts_with("+++") || line.starts_with("---") || line.starts_with("diff --git") {
            continue;
        }
        if line.starts_with('+') {
            additions = additions.saturating_add(1);
        } else if line.starts_with('-') {
            deletions = deletions.saturating_add(1);
        }
    }
    (additions, deletions)
}

/// Inspect a local Git worktree using hardened `git` invocations only.
///
/// Isolates workspace root (`cwd/.git` + `GIT_CEILING_DIRECTORIES`), enumerates
/// and neutralizes all local/included `filter.*`/`diff.*`/`protocol.*`/`credential.*`/
/// `gpg.*`/`remote.*` execution vectors, disables lazy promisor fetches, and
/// strips sensitive/escaping paths before returning.
pub fn inspect_git_snapshot(
    cwd: &Path,
    existing_base_sha: Option<&str>,
) -> Result<GitSnapshotDto, &'static str> {
    let canon_cwd = validate_git_workspace_root(cwd)?;
    let overrides = collect_dynamic_config_overrides(&canon_cwd)?;

    let head_out = run_hardened_git_with_overrides(
        &canon_cwd,
        &overrides,
        &["rev-parse", "HEAD"],
        GIT_CMD_TIMEOUT,
        4096,
    )?;
    let head_sha = if head_out.success {
        valid_sha40(&head_out.stdout)
    } else {
        None
    };

    let branch_out = run_hardened_git_with_overrides(
        &canon_cwd,
        &overrides,
        &["rev-parse", "--abbrev-ref", "HEAD"],
        GIT_CMD_TIMEOUT,
        4096,
    )?;
    let branch = if branch_out.success {
        sanitize_single_line(&branch_out.stdout, 120)
    } else {
        String::new()
    };

    let numstat_out = if head_sha.is_some() {
        run_hardened_git_with_overrides(
            &canon_cwd,
            &overrides,
            &[
                "diff",
                "HEAD",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "--numstat",
            ],
            GIT_CMD_TIMEOUT,
            MAX_STATUS_BYTES,
        )?
    } else {
        run_hardened_git_with_overrides(
            &canon_cwd,
            &overrides,
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "--numstat",
            ],
            GIT_CMD_TIMEOUT,
            MAX_STATUS_BYTES,
        )?
    };
    let numstat = if numstat_out.success {
        parse_numstat(&numstat_out.stdout)
    } else {
        HashMap::new()
    };

    let status_out = run_hardened_git_with_overrides(
        &canon_cwd,
        &overrides,
        &["status", "--porcelain=v1", "-uall"],
        GIT_CMD_TIMEOUT,
        MAX_STATUS_BYTES,
    )?;
    if !status_out.success {
        return Err("git_status_failed");
    }

    let mut changed_files = Vec::new();
    let mut sensitive_set: BTreeSet<String> = BTreeSet::new();
    for line in status_out.stdout.lines() {
        let Some((raw_path, status)) = parse_porcelain_entry(line) else {
            continue;
        };
        match validate_diff_relative_path(&canon_cwd, &raw_path) {
            Ok(safe_path) => {
                if changed_files.len() >= MAX_CHANGED_FILES {
                    continue;
                }
                let (additions, deletions) = numstat
                    .get(&safe_path)
                    .or_else(|| numstat.get(&raw_path))
                    .copied()
                    .unwrap_or((0, 0));
                changed_files.push(GitChangedFileDto {
                    path: safe_path,
                    status: status.to_string(),
                    additions,
                    deletions,
                });
            }
            Err("sensitive_file_refused") => {
                if sensitive_set.len() < MAX_SENSITIVE_CHANGED_FILES
                    && let Some(flagged) =
                        validate_flagged_sensitive_relative_path(&canon_cwd, &raw_path)
                    {
                        sensitive_set.insert(flagged);
                    }
            }
            Err(_) => continue,
        }
    }
    scan_active_git_hooks(&canon_cwd, &mut sensitive_set);
    let sensitive_changed_files: Vec<String> = sensitive_set
        .into_iter()
        .take(MAX_SENSITIVE_CHANGED_FILES)
        .collect();

    let base_sha = existing_base_sha
        .and_then(valid_sha40)
        .or_else(|| head_sha.clone());

    let ahead_commits = match (base_sha.as_deref(), head_sha.as_deref()) {
        (Some(base), Some(head)) if base != head => {
            let range = format!("{base}..{head}");
            let log_out = run_hardened_git_with_overrides(
                &canon_cwd,
                &overrides,
                &[
                    "log",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--format=%H%x09%s",
                    "-n",
                    "10",
                    &range,
                ],
                GIT_CMD_TIMEOUT,
                MAX_STATUS_BYTES,
            )?;
            if log_out.success {
                parse_log_commits(&log_out.stdout)
            } else {
                Vec::new()
            }
        }
        (Some(_), Some(_)) => {
            let _ = run_hardened_git_with_overrides(
                &canon_cwd,
                &overrides,
                &[
                    "log",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--format=%H%x09%s",
                    "-n",
                    "1",
                ],
                GIT_CMD_TIMEOUT,
                4096,
            );
            Vec::new()
        }
        _ => Vec::new(),
    };

    Ok(GitSnapshotDto {
        branch,
        base_sha,
        head_sha,
        ahead_commits,
        changed_files,
        sensitive_changed_files,
    })
}

/// Inspect a single workspace-relative file diff using hardened `git diff`
/// (`<= 64 KiB`, `--no-ext-diff --no-textconv --no-renames -- <path>`).
///
/// Refuses directory targets, leading-dash flags, escapes, sensitive paths, and
/// any multi-file or mismatched diff output headers.
pub fn inspect_file_diff(cwd: &Path, relative_path: &str) -> Result<GitFileDiffDto, &'static str> {
    let canon_cwd = validate_git_workspace_root(cwd)?;
    let safe_path = validate_diff_relative_path(&canon_cwd, relative_path)?;
    let overrides = collect_dynamic_config_overrides(&canon_cwd)?;

    let out = run_hardened_git_with_overrides(
        &canon_cwd,
        &overrides,
        &[
            "diff",
            "HEAD",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--",
            &safe_path,
        ],
        GIT_CMD_TIMEOUT,
        MAX_DIFF_BYTES,
    )?;

    let result = if out.success {
        out
    } else {
        // Only fall back when HEAD is unborn; fail closed on corrupted/promisor repos.
        let head_check = run_hardened_git_with_overrides(
            &canon_cwd,
            &overrides,
            &["rev-parse", "--verify", "HEAD"],
            GIT_CMD_TIMEOUT,
            256,
        )?;
        if head_check.success {
            return Err("git_diff_failed");
        }
        run_hardened_git_with_overrides(
            &canon_cwd,
            &overrides,
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "--",
                &safe_path,
            ],
            GIT_CMD_TIMEOUT,
            MAX_DIFF_BYTES,
        )?
    };

    if !result.success {
        return Err("git_diff_failed");
    }

    validate_single_file_diff_output(&canon_cwd, &safe_path, &result.stdout)?;

    let mut diff = result.stdout;
    let mut truncated = result.truncated;

    // For brand-new untracked regular files inside `cwd`, render a bounded
    // synthetic unified diff without executing any external diff program.
    if diff.is_empty() {
        let full = canon_cwd.join(&safe_path);
        if let Ok(meta) = std::fs::symlink_metadata(&full)
            && meta.file_type().is_file()
                && let Ok(file) = std::fs::File::open(&full) {
                    let (bytes, file_truncated) = read_bounded(file, MAX_DIFF_BYTES / 2);
                    if !bytes.contains(&0)
                        && let Ok(text) = std::str::from_utf8(&bytes) {
                            let lines: Vec<&str> = text.lines().collect();
                            let mut synthetic = format!(
                                "--- /dev/null\n+++ b/{safe_path}\n@@ -0,0 +1,{} @@\n",
                                lines.len()
                            );
                            for line in lines {
                                if synthetic.len() + line.len() + 2 > MAX_DIFF_BYTES {
                                    truncated = true;
                                    break;
                                }
                                synthetic.push('+');
                                synthetic.push_str(line);
                                synthetic.push('\n');
                            }
                            diff = synthetic;
                            truncated = truncated || file_truncated;
                        }
                }
    }

    let (additions, deletions) = count_diff_stats(&diff);
    Ok(GitFileDiffDto {
        path: safe_path,
        diff,
        additions,
        deletions,
        truncated,
    })
}

/// Build the closed Channel-2 `tool_completed` activity payload for a Git SHA
/// snapshot (v2.4 `H8`). Contains zero paths, branch names, commit subjects,
/// or diff hunks.
pub(in crate::acp) fn build_git_sha_record_payload(
    harness: &str,
    base_sha: Option<&str>,
    head_sha: Option<&str>,
    files_changed_count: usize,
) -> Value {
    let valid_harness = match harness {
        "grok-build" | "cursor-agent" | "agy" | "claude-code" => harness,
        _ => "cursor-agent",
    };
    let clamped_count = files_changed_count.min(MAX_RECORDED_FILES_COUNT);
    let mut obj = serde_json::Map::new();
    obj.insert("label".into(), json!("Git snapshot"));
    obj.insert("harness".into(), json!(valid_harness));
    obj.insert("toolName".into(), json!("git"));
    obj.insert("toolCategory".into(), json!("write"));
    if let Some(base) = base_sha.and_then(valid_sha40) {
        obj.insert("baseSha".into(), json!(base));
    }
    if let Some(head) = head_sha.and_then(valid_sha40) {
        obj.insert("headSha".into(), json!(head));
    }
    obj.insert("filesChangedCount".into(), json!(clamped_count));
    Value::Object(obj)
}

fn thread_context(
    runtime: &AcpRuntime,
    execution_id: &str,
) -> Result<(PathBuf, Option<String>, String), Refusal> {
    runtime
        .shared
        .check_not_poisoned()
        .map_err(|_| Refusal::HostUnavailable)?;
    if !usable_id(execution_id) {
        return Err(Refusal::InvalidInput);
    }
    let rt = runtime
        .shared
        .lock_runtime()
        .map_err(|_| Refusal::HostUnavailable)?;
    let cwd = rt.meta.cwd.clone();
    let Some(thread) = rt.threads.iter().find(|t| t.execution_id == execution_id) else {
        return Err(Refusal::UnknownExecution);
    };
    Ok((cwd, thread.base_sha.clone(), thread.harness.clone()))
}

pub fn git_snapshot_impl(
    runtime: &AcpRuntime,
    execution_id: &str,
) -> Result<GitSnapshotDto, Refusal> {
    let (cwd, existing_base_sha, _) = thread_context(runtime, execution_id)?;
    let snapshot = inspect_git_snapshot(&cwd, existing_base_sha.as_deref())
        .map_err(|_| Refusal::HostUnavailable)?;

    let mut updated_sha = false;
    {
        let mut rt = runtime
            .shared
            .lock_runtime()
            .map_err(|_| Refusal::HostUnavailable)?;
        if let Some(thread) = rt.threads.iter_mut().find(|t| t.execution_id == execution_id) {
            if thread.base_sha.is_none() && snapshot.base_sha.is_some() {
                thread.base_sha = snapshot.base_sha.clone();
                updated_sha = true;
            }
            if snapshot.head_sha.is_some() && thread.head_sha != snapshot.head_sha {
                thread.head_sha = snapshot.head_sha.clone();
                updated_sha = true;
            }
        }
    }
    if updated_sha {
        runtime.persist_thread_index_row(execution_id);
    }
    Ok(snapshot)
}

pub fn file_diff_impl(
    runtime: &AcpRuntime,
    execution_id: &str,
    relative_path: &str,
) -> Result<GitFileDiffDto, Refusal> {
    let (cwd, _, _) = thread_context(runtime, execution_id)?;
    inspect_file_diff(&cwd, relative_path).map_err(|reason| match reason {
        "leading_dash_refused"
        | "sensitive_file_refused"
        | "directory_refused"
        | "multi_file_diff_refused"
        | "path_escape"
        | "outside_workspace"
        | "invalid_path" => Refusal::InvalidInput,
        _ => Refusal::HostUnavailable,
    })
}

pub fn record_git_sha_impl(runtime: &AcpRuntime, execution_id: &str) -> AcpReply {
    if runtime.shared.is_poisoned() {
        return AcpReply::failure(HOST_STATE_POISONED);
    }
    let (cwd, existing_base_sha, harness) = match thread_context(runtime, execution_id) {
        Ok(ctx) => ctx,
        Err(Refusal::UnknownExecution) => return AcpReply::failure("unknown_thread"),
        Err(Refusal::HostUnavailable) => return AcpReply::failure(HOST_STATE_POISONED),
        Err(_) => return AcpReply::failure("invalid_input"),
    };
    let Ok(snapshot) = inspect_git_snapshot(&cwd, existing_base_sha.as_deref()) else {
        return AcpReply::failure("git_unavailable");
    };
    {
        let Ok(mut rt) = runtime.shared.lock_runtime() else {
            return AcpReply::failure(HOST_STATE_POISONED);
        };
        if let Some(thread) = rt.threads.iter_mut().find(|t| t.execution_id == execution_id) {
            if thread.base_sha.is_none() {
                thread.base_sha = snapshot.base_sha.clone();
            }
            if snapshot.head_sha.is_some() {
                thread.head_sha = snapshot.head_sha.clone();
            }
        }
    }
    runtime.persist_thread_index_row(execution_id);
    let body = build_git_sha_record_payload(
        &harness,
        snapshot.base_sha.as_deref(),
        snapshot.head_sha.as_deref(),
        snapshot.changed_files.len(),
    );
    runtime.record(execution_id, "tool_completed", body);
    AcpReply::success(Some(execution_id.to_string()), &harness, "recorded")
}

#[tauri::command]
pub async fn acp_git_snapshot(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    execution_id: String,
) -> Result<GitSnapshotDto, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    tauri::async_runtime::spawn_blocking(move || git_snapshot_impl(&runtime, &execution_id))
        .await
        .map_err(|_| Refusal::HostUnavailable)?
}

#[tauri::command]
pub async fn acp_file_diff(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    execution_id: String,
    relative_path: String,
) -> Result<GitFileDiffDto, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    tauri::async_runtime::spawn_blocking(move || {
        file_diff_impl(&runtime, &execution_id, &relative_path)
    })
    .await
    .map_err(|_| Refusal::HostUnavailable)?
}

#[tauri::command]
pub async fn acp_record_git_sha(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    execution_id: String,
) -> Result<AcpReply, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    Ok(
        tauri::async_runtime::spawn_blocking(move || record_git_sha_impl(&runtime, &execution_id))
            .await
            .unwrap_or_else(|_| AcpReply::failure("not_running")),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::acp::build_record_body;
    use crate::acp::thread_index::ThreadIndexStore;
    use crate::acp::Thread;
    use crate::keychain::InMemoryKeychain;
    use crate::settings_store::SettingsStore;
    use std::collections::BTreeSet;
    use tempfile::TempDir;

    fn run_setup_git(cwd: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .current_dir(cwd)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", NULL_DEVICE)
            .env("GIT_TERMINAL_PROMPT", "0")
            .args(args)
            .output()
            .expect("spawn setup git");
        assert!(
            output.status.success(),
            "setup git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).into_owned()
    }

    fn init_temp_repo() -> TempDir {
        let dir = TempDir::new().expect("create temp git repo");
        run_setup_git(dir.path(), &["init", "-b", "main"]);
        run_setup_git(dir.path(), &["config", "user.name", "Test Author"]);
        run_setup_git(dir.path(), &["config", "user.email", "test@example.invalid"]);
        std::fs::create_dir_all(dir.path().join("src")).expect("create src");
        std::fs::write(dir.path().join("src/app.ts"), "export const v = 1;\n").expect("write app");
        run_setup_git(dir.path(), &["add", "src/app.ts"]);
        run_setup_git(dir.path(), &["commit", "-m", "initial commit"]);
        dir
    }

    #[cfg(unix)]
    fn write_marker_script(dir: &Path, name: &str, marker: &Path, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let script = dir.join(name);
        let content = format!("#!/bin/sh\ntouch \"{}\"\n{}\n", marker.display(), body);
        std::fs::write(&script, content).expect("write marker script");
        let mut perms = std::fs::metadata(&script).expect("stat script").permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script, perms).expect("chmod script");
        script
    }

    fn runtime_for_repo(cwd: &Path, execution_id: &str) -> (TempDir, Arc<AcpRuntime>) {
        let scratch = TempDir::new().expect("scratch");
        let settings = SettingsStore::new(scratch.path().join("settings.json"));
        let index = ThreadIndexStore::new(scratch.path().join("threads.json"));
        let keychain = Arc::new(InMemoryKeychain::new());
        let runtime = AcpRuntime::with_stores(settings, index, keychain);
        let mut rt = runtime.shared.runtime.lock().expect("runtime");
        rt.meta.cwd = cwd.to_path_buf();
        rt.threads.push(Thread {
            execution_id: execution_id.to_string(),
            prior_execution_id: None,
            pending_continuity_handoff: None,
            acp_session_id: "sess-1".to_string(),
            harness: "cursor-agent".to_string(),
            title: "Git test".to_string(),
            status: "waiting".to_string(),
            messages: Vec::new(),
            tools: Vec::new(),
            plan: Vec::new(),
            files: Vec::new(),
            opened_files: Vec::new(),
            edited_files: Vec::new(),
            base_sha: None,
            head_sha: None,
            thinking_active: false,
            thinking_ms: 0,
            thinking_started_at: None,
            config_options: Vec::new(),
            selected_model: None,
            selected_options: std::collections::BTreeMap::new(),
            turn_index: 0,
            uses_modes: false,
            first_prompt_dispatched: false,
            k5_attached: false,
            k5_capsule_id: None,
            usage: String::new(),
            agent_bytes: 0,
            pending_stop_reason: None,
            queued_prompts: 0,
            unconsumed_user_prompt: None,
            consumed_prompt_message_id: None,
            active_prompt_rpc_id: None,
            watchdog_tripped: false,
            loading_session: false,
        });
        drop(rt);
        (scratch, runtime)
    }

    #[cfg(unix)]
    #[test]
    fn malicious_git_config_vectors_with_positive_controls_create_zero_marker_files() {
        // 1. Positive control + hardened defense for textconv (isolated from diff.external
        //    so unhardened git diff genuinely executes textconv with proper $1 script).
        {
            let repo = init_temp_repo();
            let marker_dir = TempDir::new().expect("marker dir");
            let textconv_marker = marker_dir.path().join("textconv.marker");
            let tc_script = write_marker_script(
                marker_dir.path(),
                "textconv.sh",
                &textconv_marker,
                "cat \"$1\"",
            );
            std::fs::write(repo.path().join(".gitattributes"), "*.ts diff=evil\n")
                .expect("write .gitattributes");
            let cfg_path = repo.path().join(".git/config");
            let mut cfg = std::fs::read_to_string(&cfg_path).expect("read config");
            cfg.push_str(&format!(
                "\n[diff \"evil\"]\n\ttextconv = {}\n",
                tc_script.display()
            ));
            std::fs::write(&cfg_path, cfg).expect("write textconv config");
            std::fs::write(repo.path().join("src/app.ts"), "export const v = 2;\n")
                .expect("modify app.ts");

            // Positive control: unhardened git diff MUST fire textconv.
            let _ = Command::new("git")
                .current_dir(repo.path())
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_CONFIG_GLOBAL", NULL_DEVICE)
                .args(["diff", "HEAD", "--", "src/app.ts"])
                .output()
                .expect("unhardened textconv control");
            assert!(
                textconv_marker.exists(),
                "positive control failed: unhardened git diff did not invoke textconv"
            );
            std::fs::remove_file(&textconv_marker).expect("clear textconv control marker");

            // Hardened inspection must create 0 markers.
            let snap = inspect_git_snapshot(repo.path(), None).expect("hardened snapshot");
            assert!(snap.changed_files.iter().any(|f| f.path == "src/app.ts"));
            let diff = inspect_file_diff(repo.path(), "src/app.ts").expect("hardened diff");
            assert!(diff.diff.contains("+export const v = 2;"));
            assert!(
                !textconv_marker.exists(),
                "diff.evil.textconv must NOT execute under hardened git_inspector"
            );
        }

        // 2. Positive control + hardened defense for filter clean/smudge/process defined
        //    via [include] and [includeIf] (C1).
        {
            let repo = init_temp_repo();
            let marker_dir = TempDir::new().expect("marker dir");
            let clean_marker = marker_dir.path().join("filter_clean.marker");
            let smudge_marker = marker_dir.path().join("filter_smudge.marker");
            let proc_marker = marker_dir.path().join("filter_process.marker");

            let clean_script = write_marker_script(
                marker_dir.path(),
                "clean.sh",
                &clean_marker,
                "cat",
            );
            let smudge_script = write_marker_script(
                marker_dir.path(),
                "smudge.sh",
                &smudge_marker,
                "cat",
            );
            let proc_script = write_marker_script(
                marker_dir.path(),
                "proc.sh",
                &proc_marker,
                "exit 0",
            );

            let inc_clean = marker_dir.path().join("hostile-clean.inc");
            std::fs::write(
                &inc_clean,
                format!(
                    "[filter \"evilclean\"]\n\tclean = {}\n\tsmudge = {}\n\trequired = true\n",
                    clean_script.display(),
                    smudge_script.display()
                ),
            )
            .expect("write hostile clean include");

            let inc_proc = marker_dir.path().join("hostile-proc.inc");
            std::fs::write(
                &inc_proc,
                format!(
                    "[filter \"evilproc\"]\n\tprocess = {}\n\trequired = true\n",
                    proc_script.display()
                ),
            )
            .expect("write hostile proc include");

            std::fs::write(repo.path().join("src/extra.rs"), "pub fn x() {}\n")
                .expect("write extra.rs");
            run_setup_git(repo.path(), &["add", "src/extra.rs"]);
            run_setup_git(repo.path(), &["commit", "-m", "add extra.rs"]);

            std::fs::write(
                repo.path().join(".gitattributes"),
                "*.ts filter=evilclean\n*.rs filter=evilproc\n",
            )
            .expect("write .gitattributes");
            let canon_repo = std::fs::canonicalize(repo.path()).expect("canon repo");
            let cfg_path = repo.path().join(".git/config");
            let mut cfg = std::fs::read_to_string(&cfg_path).expect("read config");
            cfg.push_str(&format!(
                "\n[include]\n\tpath = {}\n[includeIf \"gitdir:{}/\"]\n\tpath = {}\n",
                inc_clean.display(),
                canon_repo.display(),
                inc_proc.display()
            ));
            std::fs::write(&cfg_path, cfg).expect("write include config");

            // Make both tracked files stat-dirty so git evaluates clean/process filters.
            std::fs::write(repo.path().join("src/app.ts"), "export const v = 99;\n")
                .expect("dirty app.ts");
            std::fs::write(repo.path().join("src/extra.rs"), "pub fn x() -> u32 { 1 }\n")
                .expect("dirty extra.rs");

            // Positive control: unhardened git diff executes BOTH [include] filter.clean
            // and [includeIf] filter.process.
            let _ = Command::new("git")
                .current_dir(repo.path())
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_CONFIG_GLOBAL", NULL_DEVICE)
                .args(["diff", "HEAD", "--", "src/app.ts", "src/extra.rs"])
                .output()
                .expect("unhardened filter control");
            assert!(
                clean_marker.exists(),
                "positive control failed: unhardened git diff did not invoke included filter.clean"
            );
            assert!(
                proc_marker.exists(),
                "positive control failed: unhardened git diff did not invoke includeIf filter.process"
            );
            std::fs::remove_file(&clean_marker).expect("clear clean control marker");
            std::fs::remove_file(&proc_marker).expect("clear proc control marker");
            let _ = std::fs::remove_file(&smudge_marker);

            // Hardened inspection must neutralize every filter from [include] / [includeIf].
            let snap = inspect_git_snapshot(repo.path(), None).expect("hardened filter snapshot");
            assert!(snap.changed_files.iter().any(|f| f.path == "src/app.ts"));
            let diff_ts = inspect_file_diff(repo.path(), "src/app.ts").expect("hardened ts diff");
            assert!(diff_ts.diff.contains("+export const v = 99;"));
            let diff_rs = inspect_file_diff(repo.path(), "src/extra.rs").expect("hardened rs diff");
            assert!(diff_rs.diff.contains("+pub fn x() -> u32 { 1 }"));

            assert!(
                !clean_marker.exists(),
                "included filter.*.clean must NOT execute"
            );
            assert!(
                !smudge_marker.exists(),
                "included filter.*.smudge must NOT execute"
            );
            assert!(
                !proc_marker.exists(),
                "includeIf filter.*.process must NOT execute"
            );
        }

        // 3. Positive control + hardened defense for partial-clone promisor lazy-fetch
        //    via protocol.ext.allow=always and core.sshCommand (C2).
        {
            let repo = init_temp_repo();
            let marker_dir = TempDir::new().expect("marker dir");
            let ext_marker = marker_dir.path().join("promisor_ext.marker");
            let ssh_marker = marker_dir.path().join("ssh_cmd.marker");
            let ext_script = write_marker_script(
                marker_dir.path(),
                "ext.sh",
                &ext_marker,
                "exit 1",
            );
            let ssh_script = write_marker_script(
                marker_dir.path(),
                "ssh.sh",
                &ssh_marker,
                "exit 1",
            );

            // Find blob OID for src/app.ts in HEAD and delete the loose object so
            // git attempts a lazy promisor fetch when diffing HEAD.
            let blob_oid = run_setup_git(repo.path(), &["rev-parse", "HEAD:src/app.ts"])
                .trim()
                .to_string();
            assert_eq!(blob_oid.len(), 40);
            let loose_obj = repo
                .path()
                .join(".git/objects")
                .join(&blob_oid[..2])
                .join(&blob_oid[2..]);
            std::fs::remove_file(&loose_obj).expect("remove loose blob to simulate partial clone");

            let pack_dir = repo.path().join(".git/objects/pack");
            std::fs::create_dir_all(&pack_dir).expect("create pack dir");
            std::fs::write(
                pack_dir.join("pack-0000000000000000000000000000000000000000.promisor"),
                b"",
            )
            .expect("write promisor marker");

            let cfg_path = repo.path().join(".git/config");
            let mut cfg = std::fs::read_to_string(&cfg_path).expect("read config");
            cfg = cfg.replace(
                "repositoryformatversion = 0",
                "repositoryformatversion = 1",
            );
            cfg.push_str(&format!(
                "\n[extensions]\n\tpartialClone = origin\n[remote \"origin\"]\n\turl = ext::{}\n\tpromisor = true\n[protocol \"ext\"]\n\tallow = always\n[core]\n\tsshCommand = {}\n",
                ext_script.display(),
                ssh_script.display()
            ));
            std::fs::write(&cfg_path, cfg).expect("write promisor config");
            std::fs::write(repo.path().join("src/app.ts"), "export const v = 7;\n")
                .expect("modify app.ts");

            // Positive control: unhardened git diff HEAD triggers lazy promisor ext:: fetch.
            let _ = Command::new("git")
                .current_dir(repo.path())
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_CONFIG_GLOBAL", NULL_DEVICE)
                .args(["diff", "HEAD", "--", "src/app.ts"])
                .output()
                .expect("unhardened promisor control");
            assert!(
                ext_marker.exists(),
                "positive control failed: unhardened promisor repo did not execute ext:: remote"
            );
            std::fs::remove_file(&ext_marker).expect("clear ext control marker");

            // Hardened inspection must execute 0 remote/ssh commands (failing cleanly on missing blob).
            let _ = inspect_git_snapshot(repo.path(), None);
            let _ = inspect_file_diff(repo.path(), "src/app.ts");
            assert!(
                !ext_marker.exists(),
                "promisor ext:: lazy fetch must NOT execute under hardened git_inspector"
            );
            assert!(
                !ssh_marker.exists(),
                "core.sshCommand must NOT execute under hardened git_inspector"
            );
        }

        // 4. Hardened defense for fsmonitor, diff.external, hooksPath, pager, and
        //    GIT_CEILING_DIRECTORIES ancestor traversal isolation (I1 + I3).
        {
            let repo = init_temp_repo();
            let marker_dir = TempDir::new().expect("marker dir");
            let fsmonitor_marker = marker_dir.path().join("fsmonitor.marker");
            let extdiff_marker = marker_dir.path().join("extdiff.marker");
            let pager_marker = marker_dir.path().join("pager.marker");
            let hook_marker = marker_dir.path().join("hook.marker");

            let fs_script = write_marker_script(
                marker_dir.path(),
                "fsmonitor.sh",
                &fsmonitor_marker,
                "exit 1",
            );
            let ext_script = write_marker_script(
                marker_dir.path(),
                "extdiff.sh",
                &extdiff_marker,
                "exit 0",
            );
            let pager_script = write_marker_script(
                marker_dir.path(),
                "pager.sh",
                &pager_marker,
                "cat",
            );
            let hooks_dir = marker_dir.path().join("hooks");
            std::fs::create_dir_all(&hooks_dir).expect("create hooks dir");
            let _ = write_marker_script(&hooks_dir, "fsmonitor-watchman", &hook_marker, "exit 1");
            let _ = write_marker_script(&hooks_dir, "pre-commit", &hook_marker, "exit 1");

            let cfg_path = repo.path().join(".git/config");
            let mut cfg = std::fs::read_to_string(&cfg_path).expect("read config");
            cfg.push_str(&format!(
                "\n[core]\n\tfsmonitor = {}\n\thooksPath = {}\n\tpager = {}\n[diff]\n\texternal = {}\n",
                fs_script.display(),
                hooks_dir.display(),
                pager_script.display(),
                ext_script.display()
            ));
            std::fs::write(&cfg_path, cfg).expect("write hostile config");
            std::fs::write(
                repo.path().join("src/app.ts"),
                "export const v = 2;\nexport const extra = true;\n",
            )
            .expect("modify app.ts");

            // Positive control for diff.external.
            let _ = Command::new("git")
                .current_dir(repo.path())
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_CONFIG_GLOBAL", NULL_DEVICE)
                .args(["diff", "HEAD", "--", "src/app.ts"])
                .output()
                .expect("unhardened extdiff control");
            assert!(
                extdiff_marker.exists(),
                "positive control failed: unhardened git diff did not invoke diff.external"
            );
            std::fs::remove_file(&extdiff_marker).expect("clear extdiff marker");
            let _ = std::fs::remove_file(&fsmonitor_marker);

            let snapshot = inspect_git_snapshot(repo.path(), None).expect("hardened snapshot");
            assert!(snapshot.head_sha.as_deref().is_some_and(|s| s.len() == 40));
            assert!(snapshot.changed_files.iter().any(|f| f.path == "src/app.ts"));

            let diff = inspect_file_diff(repo.path(), "src/app.ts").expect("hardened diff");
            assert!(diff.diff.contains("+export const v = 2;"));
            assert!(diff.additions >= 2);
            assert!(diff.deletions >= 1);

            assert!(!fsmonitor_marker.exists(), "core.fsmonitor must NOT execute");
            assert!(!extdiff_marker.exists(), "diff.external must NOT execute");
            assert!(!pager_marker.exists(), "core.pager must NOT execute");
            assert!(!hook_marker.exists(), "core.hooksPath hooks must NOT execute");

            // Non-repo subdirectory inside a parent repo must fail closed (never walk upward).
            let nested_non_repo = repo.path().join("nested_not_a_repo");
            std::fs::create_dir_all(&nested_non_repo).expect("create nested dir");
            assert_eq!(
                inspect_git_snapshot(&nested_non_repo, None).unwrap_err(),
                "not_a_git_workspace"
            );
        }

        // 5. Un-neutralizable filter subsection containing '=' fails closed before status/diff.
        {
            let repo = init_temp_repo();
            let cfg_path = repo.path().join(".git/config");
            let mut cfg = std::fs::read_to_string(&cfg_path).expect("read config");
            cfg.push_str("\n[filter \"a=b\"]\n\tclean = cat\n");
            std::fs::write(&cfg_path, cfg).expect("write tricky filter config");
            assert_eq!(
                inspect_git_snapshot(repo.path(), None).unwrap_err(),
                "untrusted_git_config"
            );
            assert_eq!(
                inspect_file_diff(repo.path(), "src/app.ts").unwrap_err(),
                "untrusted_git_config"
            );
        }
    }

    #[test]
    fn file_diff_refuses_leading_dash_directories_traversal_symlinks_and_sensitive_files() {
        let repo = init_temp_repo();
        let outside = TempDir::new().expect("outside dir");
        let outside_file = outside.path().join("leak.txt");
        std::fs::write(&outside_file, "outside secret\n").expect("write outside");

        // Create sensitive files at root and inside src/ (including tracked modified src/.env).
        std::fs::write(repo.path().join(".env"), "API_KEY=redacted\n").expect("write .env");
        std::fs::write(repo.path().join(".env.local"), "TOKEN=redacted\n").expect("write .env.local");
        std::fs::write(repo.path().join("cert.pem"), "-----BEGIN KEY-----\n").expect("write pem");
        std::fs::write(repo.path().join("priv.key"), "keydata\n").expect("write key");
        std::fs::write(repo.path().join("src/.env"), "SECRET_VAL=one\n").expect("write src/.env");
        std::fs::write(repo.path().join("src/id_rsa"), "PRIVATE KEY\n").expect("write src/id_rsa");
        run_setup_git(repo.path(), &["add", "src/.env", "src/id_rsa"]);
        run_setup_git(repo.path(), &["commit", "-m", "track sensitive test fixtures"]);
        std::fs::write(repo.path().join("src/.env"), "SECRET_VAL=two\n").expect("modify src/.env");
        std::fs::write(repo.path().join("src/app.ts"), "export const v = 2;\n").expect("modify app");

        // Leading-dash flag smuggling must be refused before path resolution.
        for flag in ["-p", "--ext-diff", "--textconv", " --no-index", "./-p"] {
            let err = inspect_file_diff(repo.path(), flag).unwrap_err();
            assert_eq!(err, "leading_dash_refused", "expected refusal for {flag:?}");
        }

        // Directory targets must be refused so src/ cannot leak src/.env or src/id_rsa (I2).
        for dir_target in ["src", "src/", "./src"] {
            let err = inspect_file_diff(repo.path(), dir_target).unwrap_err();
            assert_eq!(
                err, "directory_refused",
                "expected directory_refused for {dir_target:?}"
            );
        }

        // Parent traversal and absolute paths must be refused.
        for escape in ["../leak.txt", "src/../../etc/passwd", "/etc/passwd"] {
            let err = inspect_file_diff(repo.path(), escape).unwrap_err();
            assert_eq!(err, "path_escape", "expected path_escape for {escape:?}");
        }

        // Sensitive files (including id_rsa and nested src/.env) must be refused and hidden from snapshots.
        for sensitive in [
            ".env",
            ".env.local",
            "src/.env",
            "src/id_rsa",
            "cert.pem",
            "priv.key",
            ".git/config",
            "app-secret.txt",
            "db-credentials.yaml",
        ] {
            let err = inspect_file_diff(repo.path(), sensitive).unwrap_err();
            assert_eq!(
                err, "sensitive_file_refused",
                "expected sensitive refusal for {sensitive:?}"
            );
        }

        let snapshot = inspect_git_snapshot(repo.path(), None).expect("snapshot filters secrets");
        for file in &snapshot.changed_files {
            assert!(
                !is_sensitive_workspace_path(Path::new(&file.path)),
                "sensitive file leaked into snapshot: {}",
                file.path
            );
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let escape_link = repo.path().join("escape.ts");
            symlink(&outside_file, &escape_link).expect("create escaping symlink");
            let err = inspect_file_diff(repo.path(), "escape.ts").unwrap_err();
            assert_eq!(err, "path_escape", "escaping symlink must be refused");

            let dir_link = repo.path().join("src_link");
            symlink(repo.path().join("src"), &dir_link).expect("create in-workspace dir symlink");
            let err = inspect_file_diff(repo.path(), "src_link").unwrap_err();
            assert_eq!(
                err, "directory_refused",
                "symlink pointing to in-workspace directory must be refused"
            );
        }

        // Deleted tracked directory containing tracked sensitive files must STILL fail closed via header validation (I2).
        std::fs::remove_dir_all(repo.path().join("src")).expect("delete tracked src dir");
        let deleted_dir_err = inspect_file_diff(repo.path(), "src").unwrap_err();
        assert!(
            matches!(
                deleted_dir_err,
                "sensitive_file_refused" | "multi_file_diff_refused"
            ),
            "deleted tracked directory must fail closed, got {deleted_dir_err:?}"
        );
    }

    #[test]
    fn snapshot_captures_base_sha_and_detects_new_head_sha_and_ahead_commits() {
        let repo = init_temp_repo();
        let (_scratch, runtime) = runtime_for_repo(repo.path(), "desktop.exec.gitsha01");

        let first = git_snapshot_impl(&runtime, "desktop.exec.gitsha01").expect("first snapshot");
        let base_sha = first.base_sha.clone().expect("base sha");
        assert_eq!(base_sha.len(), 40);
        assert_eq!(first.head_sha.as_deref(), Some(base_sha.as_str()));
        assert_eq!(first.branch, "main");
        assert!(first.ahead_commits.is_empty());

        // Create a second commit in the temp repo.
        std::fs::write(repo.path().join("src/app.ts"), "export const v = 2;\n").expect("edit app");
        run_setup_git(repo.path(), &["add", "src/app.ts"]);
        run_setup_git(repo.path(), &["commit", "-m", "bump version to 2"]);

        let second = git_snapshot_impl(&runtime, "desktop.exec.gitsha01").expect("second snapshot");
        let head_sha = second.head_sha.clone().expect("head sha");
        assert_eq!(head_sha.len(), 40);
        assert_eq!(second.base_sha.as_deref(), Some(base_sha.as_str()));
        assert_ne!(head_sha, base_sha);
        assert_eq!(second.ahead_commits.len(), 1);
        assert_eq!(second.ahead_commits[0].sha, head_sha);
        assert_eq!(second.ahead_commits[0].short_sha, &head_sha[..7]);
        assert_eq!(second.ahead_commits[0].subject, "bump version to 2");

        // Record bounded Channel-2 SHA activity and verify closed key set.
        let reply = record_git_sha_impl(&runtime, "desktop.exec.gitsha01");
        assert!(reply.ok);
        let recorded = runtime
            .shared
            .recorded_for_test
            .lock()
            .expect("recorded")
            .clone();
        assert_eq!(recorded.len(), 1);
        let obj = recorded[0].as_object().expect("json object");
        let keys: BTreeSet<&str> = obj.keys().map(String::as_str).collect();
        let expected: BTreeSet<&str> = [
            "executionId",
            "activity",
            "observationId",
            "harness",
            "label",
            "toolName",
            "toolCategory",
            "baseSha",
            "headSha",
            "filesChangedCount",
        ]
        .into_iter()
        .collect();
        assert_eq!(keys, expected);
        assert_eq!(obj["activity"], "tool_completed");
        assert_eq!(obj["label"], "Git snapshot");
        assert_eq!(obj["toolName"], "git");
        assert_eq!(obj["toolCategory"], "write");
        assert_eq!(obj["baseSha"], base_sha);
        assert_eq!(obj["headSha"], head_sha);
        assert_eq!(obj["filesChangedCount"], 0);
    }

    #[test]
    fn git_sha_activity_fixture_matches_rust_record_body() {
        let payload = build_git_sha_record_payload(
            "cursor-agent",
            Some("1111111111111111111111111111111111111111"),
            Some("2222222222222222222222222222222222222222"),
            2,
        );
        let full = build_record_body(
            "desktop.exec.gitsha01",
            "tool_completed",
            "obs.gitsha.01",
            payload,
        );
        let rendered = format!(
            "{}\n",
            serde_json::to_string_pretty(&full).expect("serialize fixture")
        );
        let fixture_path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../src/lib/__fixtures__/acp-wire/git-sha-activity.json");
        if std::env::var("UPDATE_ACP_FIXTURES").as_deref() == Ok("1") {
            std::fs::write(&fixture_path, &rendered).expect("update git-sha-activity fixture");
        }
        let existing =
            std::fs::read_to_string(&fixture_path).expect("read git-sha-activity.json fixture");
        assert_eq!(
            existing, rendered,
            "git-sha-activity.json drifted from Rust build_record_body output"
        );
    }

    #[test]
    fn snapshot_flags_sensitive_changed_files_including_env_hooks_pem_key_and_npmrc() {
        let repo = init_temp_repo();

        // Clean repo with only default git `.sample` hooks has zero flagged sensitive files.
        let clean = inspect_git_snapshot(repo.path(), None).expect("clean snapshot");
        assert!(
            clean.sensitive_changed_files.is_empty(),
            "clean repo with default .sample hooks must not flag sensitive files: {:?}",
            clean.sensitive_changed_files
        );

        // Normal source files containing "secret" or "credentials" in filename do not
        // produce false-positive OQ-3 alerts in `sensitiveChangedFiles`.
        std::fs::write(repo.path().join("src/secret_helper.ts"), "export const x = 1;\n")
            .expect("write normal file");
        let benign = inspect_git_snapshot(repo.path(), None).expect("benign snapshot");
        assert!(
            benign.sensitive_changed_files.is_empty(),
            "benign source file must not appear in sensitiveChangedFiles: {:?}",
            benign.sensitive_changed_files
        );

        // Dirty sensitive files across all spec patterns (.env*, .git/hooks/*, *.pem, *.key, .npmrc).
        std::fs::write(repo.path().join(".env"), "KEY=1\n").expect("write .env");
        std::fs::write(repo.path().join(".env.local"), "KEY=2\n").expect("write .env.local");
        std::fs::write(repo.path().join("certs.pem"), "pem-data\n").expect("write pem");
        std::fs::write(repo.path().join("tls.key"), "key-data\n").expect("write key");
        std::fs::write(repo.path().join(".npmrc"), "//registry/:_authToken=redacted\n")
            .expect("write .npmrc");
        let hooks_dir = repo.path().join(".git/hooks");
        std::fs::create_dir_all(&hooks_dir).expect("ensure hooks dir");
        std::fs::write(hooks_dir.join("pre-commit"), "#!/bin/sh\nexit 0\n")
            .expect("write active hook");
        std::fs::write(hooks_dir.join("post-commit.sample"), "#!/bin/sh\nexit 0\n")
            .expect("write sample hook");

        let dirty = inspect_git_snapshot(repo.path(), None).expect("dirty snapshot");
        for expected in [
            ".env",
            ".env.local",
            ".git/hooks/pre-commit",
            ".npmrc",
            "certs.pem",
            "tls.key",
        ] {
            assert!(
                dirty.sensitive_changed_files.iter().any(|p| p == expected),
                "expected {expected} in sensitiveChangedFiles, got {:?}",
                dirty.sensitive_changed_files
            );
            assert!(
                !dirty.changed_files.iter().any(|f| f.path == expected),
                "sensitive file {expected} must remain excluded from changedFiles"
            );
        }
        assert!(
            !dirty
                .sensitive_changed_files
                .iter()
                .any(|p| p.ends_with(".sample")),
            "inactive .sample git hooks must not be flagged: {:?}",
            dirty.sensitive_changed_files
        );

        // Verify camelCase wire serialization key is `sensitiveChangedFiles`.
        let serialized = serde_json::to_value(&dirty).expect("serialize GitSnapshotDto");
        let wire_list = serialized["sensitiveChangedFiles"]
            .as_array()
            .expect("sensitiveChangedFiles array");
        assert_eq!(wire_list.len(), dirty.sensitive_changed_files.len());
    }
}
