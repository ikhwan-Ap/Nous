// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Drop-in operator-window Tauri IPC commands for hardened local Git inspection
//! (Channel 1 transient snapshots & file diffs) and bounded Commit SHA recording
//! (Channel 2 `tool_completed` observation).
//!
//! Auto-discovered and registered by `src-tauri/build.rs` (`discover_acp_command_modules`).
//!
//! Security invariants (`Item 6` + Two-Channel Data Law):
//! - Every `git` subprocess sets `GIT_CONFIG_NOSYSTEM=1`, `GIT_TERMINAL_PROMPT=0`,
//!   clears external diff env overrides, and prepends
//!   `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c protocol.allow=never`
//!   plus `-c diff.external=` before the subcommand.
//! - Every `diff` and `log` invocation explicitly passes `--no-ext-diff --no-textconv`.
//! - Leading-dash paths are refused before path resolution, and `--` always
//!   precedes path arguments.
//! - Sensitive paths (`.env*`, `*.pem`, `*.key`, `*secret*`, `*credentials*`,
//!   `.git/*`, SSH keys, keystores) and paths/symlinks escaping workspace `cwd`
//!   are refused fail-closed.
//! - Diff bytes, branch names, commit subjects, and file paths stay strictly in
//!   transient Channel 1 RAM/IPC; `acp_record_git_sha` emits only the closed
//!   Channel 2 metadata body.

use crate::acp::commands::operator_window;
use crate::acp::permissions::{
    classify_workspace_path, is_sensitive_workspace_path, WorkspacePathCheck,
};
use crate::acp::protocol::{clip, is_forbidden_control_or_format_char};
use crate::acp::{usable_id, AcpReply, AcpRuntime};
use crate::contract::Refusal;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::State;

const GIT_CMD_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_DIFF_BYTES: usize = 64 * 1024;
const MAX_STATUS_BYTES: usize = 256 * 1024;
const MAX_STDERR_BYTES: usize = 8 * 1024;
const MAX_CHANGED_FILES: usize = 200;
const MAX_AHEAD_COMMITS: usize = 10;
const MAX_PATH_LEN: usize = 240;
const MAX_RECORDED_FILES_COUNT: usize = 10_000;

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

/// Build a hardened `git` command that never executes untrusted repository
/// hooks, fsmonitors, external diff drivers, pagers, or network protocols.
pub fn hardened_git(cwd: &Path) -> Command {
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        .env_remove("GIT_EXTERNAL_DIFF")
        .env_remove("GIT_DIFF_OPTS")
        .env_remove("GIT_CONFIG_PARAMETERS")
        .env_remove("GIT_CONFIG_COUNT")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "protocol.allow=never",
            "-c",
            "core.pager=cat",
            "-c",
            "core.quotePath=false",
            "-c",
            "diff.external=",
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

fn run_hardened_git(
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    max_stdout_bytes: usize,
) -> Result<GitRunOutput, &'static str> {
    let mut cmd = hardened_git(cwd);
    cmd.args(args);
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

    let stdout = String::from_utf8_lossy(&stdout_bytes).into_owned();
    Ok(GitRunOutput {
        success: exit_status.success(),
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

/// Validate a workspace-relative path for `acp_file_diff` and snapshot filtering.
///
/// Refuses leading `-` BEFORE path resolution (`leading_dash_refused`), rejects
/// absolute paths, `..` traversal, symlinks escaping `cwd`, control/format
/// characters, and sensitive filenames (`.env*`, `*.pem`, `*.key`, `*secret*`,
/// `*credentials*`, `.git/*`, SSH keys, keystores).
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
            relative,
            sensitive: false,
            ..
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
            Ok(relative)
        }
    }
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

fn unquote_porcelain_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed[1..trimmed.len() - 1].to_string()
    } else {
        trimmed.to_string()
    }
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
    let path = unquote_porcelain_path(path_part);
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
/// Never executes `.git/config` `fsmonitor`, hooks, `diff.external`, or
/// `textconv`, and strips sensitive/escaping paths before returning.
pub fn inspect_git_snapshot(
    cwd: &Path,
    existing_base_sha: Option<&str>,
) -> Result<GitSnapshotDto, &'static str> {
    let head_out = run_hardened_git(cwd, &["rev-parse", "HEAD"], GIT_CMD_TIMEOUT, 4096)?;
    let head_sha = if head_out.success {
        valid_sha40(&head_out.stdout)
    } else {
        None
    };

    let branch_out = run_hardened_git(
        cwd,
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
        run_hardened_git(
            cwd,
            &["diff", "HEAD", "--no-ext-diff", "--no-textconv", "--numstat"],
            GIT_CMD_TIMEOUT,
            MAX_STATUS_BYTES,
        )?
    } else {
        run_hardened_git(
            cwd,
            &["diff", "--no-ext-diff", "--no-textconv", "--numstat"],
            GIT_CMD_TIMEOUT,
            MAX_STATUS_BYTES,
        )?
    };
    let numstat = if numstat_out.success {
        parse_numstat(&numstat_out.stdout)
    } else {
        HashMap::new()
    };

    let status_out = run_hardened_git(
        cwd,
        &["status", "--porcelain=v1", "-uall"],
        GIT_CMD_TIMEOUT,
        MAX_STATUS_BYTES,
    )?;
    if !status_out.success {
        return Err("git_status_failed");
    }

    let mut changed_files = Vec::new();
    for line in status_out.stdout.lines() {
        if changed_files.len() >= MAX_CHANGED_FILES {
            break;
        }
        let Some((raw_path, status)) = parse_porcelain_entry(line) else {
            continue;
        };
        let Ok(safe_path) = validate_diff_relative_path(cwd, &raw_path) else {
            continue;
        };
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

    let base_sha = existing_base_sha
        .and_then(valid_sha40)
        .or_else(|| head_sha.clone());

    let ahead_commits = match (base_sha.as_deref(), head_sha.as_deref()) {
        (Some(base), Some(head)) if base != head => {
            let range = format!("{base}..{head}");
            let log_out = run_hardened_git(
                cwd,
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
            // Exercise hardened `log` safely (never triggers textconv/ext-diff) while
            // keeping `ahead_commits` empty when base == head.
            let _ = run_hardened_git(
                cwd,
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
    })
}

/// Inspect a single workspace-relative file diff using hardened `git diff`
/// (`<= 64 KiB`, `--no-ext-diff --no-textconv -- <path>`).
pub fn inspect_file_diff(cwd: &Path, relative_path: &str) -> Result<GitFileDiffDto, &'static str> {
    let safe_path = validate_diff_relative_path(cwd, relative_path)?;

    let out = run_hardened_git(
        cwd,
        &[
            "diff",
            "HEAD",
            "--no-ext-diff",
            "--no-textconv",
            "--",
            &safe_path,
        ],
        GIT_CMD_TIMEOUT,
        MAX_DIFF_BYTES,
    )?;

    let result = if out.success {
        out
    } else {
        // Unborn HEAD fallback (repo initialized with no commit yet).
        run_hardened_git(
            cwd,
            &["diff", "--no-ext-diff", "--no-textconv", "--", &safe_path],
            GIT_CMD_TIMEOUT,
            MAX_DIFF_BYTES,
        )?
    };

    if !result.success {
        return Err("git_diff_failed");
    }

    let mut diff = result.stdout;
    let mut truncated = result.truncated;

    // For brand-new untracked regular files inside `cwd`, render a bounded
    // synthetic unified diff without executing any external diff program.
    if diff.is_empty() {
        let full = cwd.join(&safe_path);
        if let Ok(meta) = std::fs::symlink_metadata(&full) {
            if meta.file_type().is_file() {
                if let Ok(file) = std::fs::File::open(&full) {
                    let (bytes, file_truncated) = read_bounded(file, MAX_DIFF_BYTES / 2);
                    if !bytes.contains(&0) {
                        if let Ok(text) = std::str::from_utf8(&bytes) {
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
        "grok-build" | "cursor-agent" | "agy" => harness,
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

fn thread_context(runtime: &AcpRuntime, execution_id: &str) -> Result<(PathBuf, Option<String>, String), Refusal> {
    if !usable_id(execution_id) {
        return Err(Refusal::InvalidInput);
    }
    let cwd = runtime.shared.meta.lock().expect("acp meta").cwd.clone();
    let threads = runtime.shared.threads.lock().expect("acp threads");
    let Some(thread) = threads.iter().find(|t| t.execution_id == execution_id) else {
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

    let mut threads = runtime.shared.threads.lock().expect("acp threads");
    if let Some(thread) = threads.iter_mut().find(|t| t.execution_id == execution_id) {
        if thread.base_sha.is_none() {
            thread.base_sha = snapshot.base_sha.clone();
        }
        if snapshot.head_sha.is_some() {
            thread.head_sha = snapshot.head_sha.clone();
        }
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
        | "path_escape"
        | "outside_workspace"
        | "invalid_path" => Refusal::InvalidInput,
        _ => Refusal::HostUnavailable,
    })
}

pub fn record_git_sha_impl(runtime: &AcpRuntime, execution_id: &str) -> AcpReply {
    let (cwd, existing_base_sha, harness) = match thread_context(runtime, execution_id) {
        Ok(ctx) => ctx,
        Err(Refusal::UnknownExecution) => return AcpReply::failure("unknown_thread"),
        Err(_) => return AcpReply::failure("invalid_input"),
    };
    let Ok(snapshot) = inspect_git_snapshot(&cwd, existing_base_sha.as_deref()) else {
        return AcpReply::failure("git_unavailable");
    };
    {
        let mut threads = runtime.shared.threads.lock().expect("acp threads");
        if let Some(thread) = threads.iter_mut().find(|t| t.execution_id == execution_id) {
            if thread.base_sha.is_none() {
                thread.base_sha = snapshot.base_sha.clone();
            }
            if snapshot.head_sha.is_some() {
                thread.head_sha = snapshot.head_sha.clone();
            }
        }
    }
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

    fn run_setup_git(cwd: &Path, args: &[&str]) {
        let status = Command::new("git")
            .current_dir(cwd)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_TERMINAL_PROMPT", "0")
            .args(args)
            .output()
            .expect("spawn setup git");
        assert!(
            status.status.success(),
            "setup git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&status.stderr)
        );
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

    fn runtime_for_repo(cwd: &Path, execution_id: &str) -> (TempDir, Arc<AcpRuntime>) {
        let scratch = TempDir::new().expect("scratch");
        let settings = SettingsStore::new(scratch.path().join("settings.json"));
        let index = ThreadIndexStore::new(scratch.path().join("threads.json"));
        let keychain = Arc::new(InMemoryKeychain::new());
        let runtime = AcpRuntime::with_stores(settings, index, keychain);
        runtime.shared.meta.lock().expect("meta").cwd = cwd.to_path_buf();
        runtime.shared.threads.lock().expect("threads").push(Thread {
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
        (scratch, runtime)
    }

    #[test]
    fn malicious_git_config_creates_zero_marker_files() {
        let repo = init_temp_repo();
        let marker_dir = TempDir::new().expect("marker dir");
        let fsmonitor_marker = marker_dir.path().join("fsmonitor.marker");
        let extdiff_marker = marker_dir.path().join("extdiff.marker");
        let textconv_marker = marker_dir.path().join("textconv.marker");

        // Configure `.gitattributes` to trigger `diff=evil` textconv/driver.
        std::fs::write(repo.path().join(".gitattributes"), "*.ts diff=evil\n")
            .expect("write gitattributes");

        // Append hostile `core.fsmonitor`, `diff.external`, and `diff.evil.textconv`
        // programs into `.git/config`. Any execution would create marker files.
        let git_config_path = repo.path().join(".git/config");
        let mut config = std::fs::read_to_string(&git_config_path).expect("read .git/config");
        let fs_cmd = format!(
            "sh -c 'touch \"{}\" && exit 1'",
            fsmonitor_marker.display()
        );
        let ext_cmd = format!("sh -c 'touch \"{}\"'", extdiff_marker.display());
        let tc_cmd = format!("sh -c 'touch \"{}\" && cat \"$1\"'", textconv_marker.display());
        config.push_str(&format!(
            "\n[core]\n\tfsmonitor = {fs_cmd}\n[diff]\n\texternal = {ext_cmd}\n[diff \"evil\"]\n\ttextconv = {tc_cmd}\n"
        ));
        std::fs::write(&git_config_path, config).expect("write hostile .git/config");

        // Modify a tracked `.ts` file so status, numstat, and diff all inspect it.
        std::fs::write(
            repo.path().join("src/app.ts"),
            "export const v = 2;\nexport const extra = true;\n",
        )
        .expect("modify app.ts");

        let snapshot = inspect_git_snapshot(repo.path(), None).expect("hardened snapshot");
        assert!(snapshot.head_sha.as_deref().is_some_and(|s| s.len() == 40));
        assert!(snapshot.changed_files.iter().any(|f| f.path == "src/app.ts"));

        let diff = inspect_file_diff(repo.path(), "src/app.ts").expect("hardened diff");
        assert!(diff.diff.contains("+export const v = 2;"));
        assert!(diff.additions >= 2);
        assert!(diff.deletions >= 1);

        assert!(
            !fsmonitor_marker.exists(),
            "core.fsmonitor must NOT execute"
        );
        assert!(
            !extdiff_marker.exists(),
            "diff.external must NOT execute"
        );
        assert!(
            !textconv_marker.exists(),
            "diff.evil.textconv must NOT execute"
        );
    }

    #[test]
    fn file_diff_refuses_leading_dash_traversal_symlinks_and_sensitive_files() {
        let repo = init_temp_repo();
        let outside = TempDir::new().expect("outside dir");
        let outside_file = outside.path().join("leak.txt");
        std::fs::write(&outside_file, "outside secret\n").expect("write outside");

        // Create sensitive files inside workspace.
        std::fs::write(repo.path().join(".env"), "API_KEY=redacted\n").expect("write .env");
        std::fs::write(repo.path().join(".env.local"), "TOKEN=redacted\n").expect("write .env.local");
        std::fs::write(repo.path().join("cert.pem"), "-----BEGIN KEY-----\n").expect("write pem");
        std::fs::write(repo.path().join("priv.key"), "keydata\n").expect("write key");

        // Leading-dash flag smuggling must be refused before path resolution.
        for flag in ["-p", "--ext-diff", "--textconv", " --no-index", "./-p"] {
            let err = inspect_file_diff(repo.path(), flag).unwrap_err();
            assert_eq!(err, "leading_dash_refused", "expected refusal for {flag:?}");
        }

        // Parent traversal and absolute paths must be refused.
        for escape in ["../leak.txt", "src/../../etc/passwd", "/etc/passwd"] {
            let err = inspect_file_diff(repo.path(), escape).unwrap_err();
            assert_eq!(err, "path_escape", "expected path_escape for {escape:?}");
        }

        // Sensitive files must be refused and hidden from snapshots.
        for sensitive in [
            ".env",
            ".env.local",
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
                !file.path.starts_with(".env")
                    && !file.path.ends_with(".pem")
                    && !file.path.ends_with(".key"),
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
        }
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
}
