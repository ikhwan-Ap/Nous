//! Canonical workspace permission containment, non-blocking prompt state,
//! and bounded thread-scoped grants for the ACP host desk.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

/// Bounded lifetime of an "Always allow in thread" grant (30 minutes).
pub const THREAD_ALLOW_TTL: Duration = Duration::from_secs(1800);

/// Maximum number of approvals served by a single "Always allow in thread" grant.
pub const THREAD_ALLOW_MAX_USES: u32 = 25;

/// Fail-closed timeout for an unapproved interactive permission request (60 seconds).
pub const PERMISSION_PROMPT_TIMEOUT: Duration = Duration::from_secs(60);

const MAX_PATH_BYTES: usize = 4096;
const MAX_SYMLINK_HOPS: usize = 32;
const MAX_OPTIONS: usize = 8;

/// Operator-controlled permission switches.
///
/// Outside-workspace denials (`outside_workspace` / `path_escape`) and the
/// in-workspace sensitive-file guard (`sensitive_file`) are invariants and cannot
/// be disabled through this struct.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionPolicy {
    pub auto_allow_workspace: bool,
    pub ask_pathless_commands: bool,
    pub ask_all_writes: bool,
}

impl Default for PermissionPolicy {
    fn default() -> Self {
        Self {
            auto_allow_workspace: true,
            ask_pathless_commands: true,
            ask_all_writes: false,
        }
    }
}

impl PermissionPolicy {
    /// Strictest fail-closed policy used when runtime policy state cannot be read
    /// (for example after an internal mutex is poisoned): disables workspace
    /// auto-allow and requires explicit operator approval for pathless commands
    /// and writes.
    pub const fn fail_closed() -> Self {
        Self {
            auto_allow_workspace: false,
            ask_pathless_commands: true,
            ask_all_writes: true,
        }
    }
}

/// Closed reason-code/decision/label triple recorded when operator policy changes.
pub fn policy_change_fact(
    prev: PermissionPolicy,
    next: PermissionPolicy,
) -> (&'static str, &'static str, &'static str) {
    let auto_changed = prev.auto_allow_workspace != next.auto_allow_workspace;
    let pathless_changed = prev.ask_pathless_commands != next.ask_pathless_commands;
    let writes_changed = prev.ask_all_writes != next.ask_all_writes;
    let changed_count =
        usize::from(auto_changed) + usize::from(pathless_changed) + usize::from(writes_changed);

    if changed_count == 1 {
        if auto_changed {
            return (
                "workspace_auto_allow_changed",
                if next.auto_allow_workspace {
                    "allowed"
                } else {
                    "denied"
                },
                "Workspace auto allow changed",
            );
        }
        if pathless_changed {
            return (
                "ask_pathless_changed",
                if next.ask_pathless_commands {
                    "allowed"
                } else {
                    "denied"
                },
                "Ask pathless commands changed",
            );
        }
        if writes_changed {
            return (
                "ask_all_writes_changed",
                if next.ask_all_writes {
                    "denied"
                } else {
                    "allowed"
                },
                "Ask all writes changed",
            );
        }
    }

    (
        "policy_updated",
        if next.auto_allow_workspace {
            "allowed"
        } else {
            "denied"
        },
        "Permission policy changed",
    )
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionOptionDto {
    pub option_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPermissionDto {
    pub request_id: String,
    pub execution_id: String,
    pub title: String,
    pub category: String,
    pub target: String,
    pub reason_code: String,
    pub tool_kind: String,
    pub allow_thread_option: bool,
    pub options: Vec<PermissionOptionDto>,
}

#[derive(Clone, Debug)]
pub(in crate::acp) enum PermissionResolution {
    Resolved {
        outcome_json: Value,
        decision: &'static str,
        reason_code: &'static str,
    },
    Aborted,
}

#[derive(Debug)]
pub(in crate::acp) struct PendingPermissionEntry {
    pub execution_id: String,
    pub harness: String,
    pub tool_kind: &'static str,
    pub category: &'static str,
    pub title: String,
    pub target: String,
    pub reason_code: &'static str,
    pub allow_thread_option: bool,
    pub options_from_harness: bool,
    pub options: Vec<PermissionOptionDto>,
    pub sender: Sender<PermissionResolution>,
}

impl PendingPermissionEntry {
    pub fn to_dto(&self, request_id: &str) -> PendingPermissionDto {
        PendingPermissionDto {
            request_id: request_id.to_string(),
            execution_id: self.execution_id.clone(),
            title: self.title.clone(),
            category: self.category.to_string(),
            target: self.target.clone(),
            reason_code: self.reason_code.to_string(),
            tool_kind: self.tool_kind.to_string(),
            allow_thread_option: self.allow_thread_option,
            options: self.options.clone(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WorkspacePathCheck {
    Inside {
        resolved: PathBuf,
        relative: String,
        sensitive: bool,
    },
    OutsideWorkspace,
    PathEscape,
}

#[derive(Clone, Debug)]
struct ThreadAllowGrant {
    granted_at: Instant,
    ttl: Duration,
    uses: u32,
    max_uses: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GrantCheck {
    Absent,
    Valid,
    Expired,
}

/// Bounded map of `(execution_id, closed tool_kind)` thread grants.
#[derive(Debug, Default)]
pub struct ThreadGrantMap {
    grants: HashMap<(String, String), ThreadAllowGrant>,
}

impl ThreadGrantMap {
    pub fn grant(&mut self, execution_id: &str, tool_kind: &str, now: Instant) {
        self.grant_with_limits(
            execution_id,
            tool_kind,
            now,
            THREAD_ALLOW_TTL,
            THREAD_ALLOW_MAX_USES,
        );
    }

    pub fn grant_with_limits(
        &mut self,
        execution_id: &str,
        tool_kind: &str,
        now: Instant,
        ttl: Duration,
        max_uses: u32,
    ) {
        self.grants.insert(
            (execution_id.to_string(), tool_kind.to_string()),
            ThreadAllowGrant {
                granted_at: now,
                ttl,
                uses: 0,
                max_uses,
            },
        );
    }

    pub fn check_and_consume(
        &mut self,
        execution_id: &str,
        tool_kind: &str,
        now: Instant,
    ) -> GrantCheck {
        let key = (execution_id.to_string(), tool_kind.to_string());
        let Some(entry) = self.grants.get_mut(&key) else {
            return GrantCheck::Absent;
        };
        if now.saturating_duration_since(entry.granted_at) >= entry.ttl
            || entry.uses >= entry.max_uses
        {
            self.grants.remove(&key);
            return GrantCheck::Expired;
        }
        entry.uses = entry.uses.saturating_add(1);
        GrantCheck::Valid
    }

    pub fn clear_execution(&mut self, execution_id: &str) {
        self.grants.retain(|(exec_id, _), _| exec_id != execution_id);
    }

    pub fn clear_all(&mut self) {
        self.grants.clear();
    }

    pub fn len(&self) -> usize {
        self.grants.len()
    }

    pub fn is_empty(&self) -> bool {
        self.grants.is_empty()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PermissionEvaluation {
    Allowed {
        reason_code: &'static str,
        outcome_json: Value,
    },
    Denied {
        reason_code: &'static str,
        outcome_json: Value,
    },
    AskUser {
        reason_code: &'static str,
        category: &'static str,
        target: String,
        allow_thread_option: bool,
        options_from_harness: bool,
        options: Vec<PermissionOptionDto>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EvaluationOutcome {
    pub evaluation: PermissionEvaluation,
    pub tool_kind: &'static str,
    pub expired_thread_grant: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Segment {
    Normal(String),
    Parent,
    Cur,
}

fn strip_verbatim_and_check_unc(raw: &str) -> Option<&str> {
    if raw.is_empty() || raw.len() > MAX_PATH_BYTES || raw.contains('\0') {
        return None;
    }
    let normalized = raw;
    if normalized.starts_with(r"\\?\UNC\")
        || normalized.starts_with(r"\\?\unc\")
        || normalized.starts_with("//?/UNC/")
        || normalized.starts_with("//?/unc/")
    {
        return None;
    }
    if normalized.starts_with(r"\\?\") || normalized.starts_with("//?/") {
        let rest = &normalized[4..];
        if parse_windows_drive_abs(rest).is_some() {
            return Some(rest);
        }
        return None;
    }
    if normalized.starts_with(r"\\") || normalized.starts_with("//") {
        return None;
    }
    Some(normalized)
}

fn parse_windows_drive_abs(s: &str) -> Option<(u8, &str)> {
    let bytes = s.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        Some((bytes[0].to_ascii_lowercase(), &s[2..]))
    } else {
        None
    }
}

fn has_windows_drive_prefix(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

fn strip_windows_verbatim_pathbuf(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        if parse_windows_drive_abs(rest).is_some() {
            return PathBuf::from(rest);
        }
    }
    path
}

fn parse_segments(tail: &str) -> Option<Vec<Segment>> {
    let norm = tail.replace('\\', "/");
    let mut out = Vec::new();
    for part in norm.split('/') {
        if part.is_empty() {
            continue;
        }
        if part == "." {
            out.push(Segment::Cur);
        } else if part == ".." {
            out.push(Segment::Parent);
        } else {
            out.push(Segment::Normal(part.to_string()));
        }
    }
    Some(out)
}

fn split_anchored_path(raw: &str) -> Option<(Option<u8>, Vec<Segment>)> {
    let stripped = strip_verbatim_and_check_unc(raw)?;
    if let Some((drive, rest)) = parse_windows_drive_abs(stripped) {
        return Some((Some(drive), parse_segments(rest)?));
    }
    if has_windows_drive_prefix(stripped) {
        return None;
    }
    if stripped.starts_with('/') {
        return Some((None, parse_segments(stripped)?));
    }
    None
}

fn anchor_root(drive: Option<u8>) -> PathBuf {
    match drive {
        Some(letter) => PathBuf::from(format!(r"{}:\", letter.to_ascii_uppercase() as char)),
        None => PathBuf::from("/"),
    }
}

fn pop_non_root(path: &mut PathBuf, drive: Option<u8>) -> bool {
    if drive.is_some() {
        let s = path.to_string_lossy();
        let trimmed = s.trim_end_matches(['\\', '/']);
        if trimmed.len() <= 2 {
            return false;
        }
        path.pop()
    } else {
        if path.as_os_str() == "/" {
            return false;
        }
        path.pop()
    }
}

/// Resolve an anchored filesystem path left-to-right through symlinks on disk
/// up to the deepest existing ancestor, appending any non-existing normal tail
/// segments while rejecting uncreated `..`, UNC paths, NUL bytes, and symlink loops.
///
/// Security ceiling (OS non-sandbox TOCTOU): this canonicalization runs in the
/// Tauri host process before replying to an ACP `session/request_permission`
/// prompt, while the harness CLI executes the actual filesystem syscall
/// asynchronously as an unsandboxed child process. Without OS sandboxing
/// (Landlock/Seatbelt/AppContainer) or host-owned `O_NOFOLLOW` descriptor
/// passing, a racing process could swap a path component for a symlink between
/// this check and the child's open/exec.
pub fn canonical_resolve_with_ancestor(path: &Path) -> Option<PathBuf> {
    canonical_resolve_with_ancestor_with(path, |p| std::fs::canonicalize(p))
}

fn canonical_resolve_with_ancestor_with<F>(path: &Path, canonicalize: F) -> Option<PathBuf>
where
    F: Fn(&Path) -> std::io::Result<PathBuf>,
{
    let raw = path.to_str()?;
    let (init_drive, init_segs) = split_anchored_path(raw)?;
    let mut current_drive = init_drive;
    let mut current = anchor_root(current_drive);
    let mut queue: VecDeque<Segment> = init_segs.into_iter().collect();
    let mut tail_mode = false;
    let mut symlink_hops = 0usize;

    while let Some(seg) = queue.pop_front() {
        match seg {
            Segment::Cur => continue,
            Segment::Parent => {
                if tail_mode || !pop_non_root(&mut current, current_drive) {
                    return None;
                }
            }
            Segment::Normal(name) => {
                if tail_mode {
                    current.push(&name);
                    continue;
                }
                let candidate = current.join(&name);
                match std::fs::symlink_metadata(&candidate) {
                    Ok(meta) if meta.file_type().is_symlink() => {
                        symlink_hops = symlink_hops.saturating_add(1);
                        if symlink_hops > MAX_SYMLINK_HOPS {
                            return None;
                        }
                        let link_target = std::fs::read_link(&candidate).ok()?;
                        let target_str = link_target.to_str()?;
                        if let Some((target_drive, target_segs)) = split_anchored_path(target_str) {
                            current_drive = target_drive;
                            current = anchor_root(current_drive);
                            for s in target_segs.into_iter().rev() {
                                queue.push_front(s);
                            }
                        } else {
                            let cleaned = strip_verbatim_and_check_unc(target_str)?;
                            if has_windows_drive_prefix(cleaned) {
                                return None;
                            }
                            let target_segs = parse_segments(cleaned)?;
                            for s in target_segs.into_iter().rev() {
                                queue.push_front(s);
                            }
                        }
                    }
                    Ok(_) => {
                        let Ok(canon) = canonicalize(&candidate) else {
                            return None;
                        };
                        let normalized = strip_windows_verbatim_pathbuf(canon);
                        if let Some((canon_drive, _)) = normalized
                            .to_str()
                            .and_then(parse_windows_drive_abs)
                        {
                            current_drive = Some(canon_drive);
                        }
                        current = normalized;
                    }
                    Err(err) if err.kind() == ErrorKind::NotFound => {
                        tail_mode = true;
                        current = candidate;
                    }
                    Err(_) => return None,
                }
            }
        }
    }

    Some(current)
}

fn is_sensitive_segment(seg: &str) -> bool {
    let lower = seg.trim().to_ascii_lowercase();
    !lower.is_empty()
        && (matches!(lower.as_str(), ".git" | ".npmrc" | ".pypirc" | ".netrc")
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
            || lower.contains("secret")
            || lower.contains("credentials"))
}

/// Returns `true` when any path segment matches `.env*`, `.git` (covering
/// `.git/hooks` and `.git/config`), `.npmrc`, `.pypirc`, `.netrc`, `id_rsa*`,
/// `id_ed25519*`, `id_ecdsa*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`,
/// `*.keystore`, `*secret*`, or `*credentials*` (case-insensitive).
pub fn is_sensitive_workspace_path(path: &Path) -> bool {
    let raw = path.to_string_lossy().replace('\\', "/");
    raw.split('/')
        .filter(|seg| !seg.is_empty() && *seg != ".")
        .any(is_sensitive_segment)
}

fn is_sensitive_relative(relative: &str) -> bool {
    relative
        .split('/')
        .filter(|seg| !seg.is_empty() && *seg != ".")
        .any(is_sensitive_segment)
}

fn normalize_lexical_no_dotdot(tail: &str) -> Option<Vec<String>> {
    let norm = tail.replace('\\', "/");
    let mut segs = Vec::new();
    for part in norm.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return None;
        }
        segs.push(part.to_string());
    }
    Some(segs)
}

fn split_windows_drive_segments(path: &Path) -> Option<(u8, Vec<String>)> {
    let text = path.to_str()?;
    let (drive, rest) = parse_windows_drive_abs(text)?;
    let segs = normalize_lexical_no_dotdot(rest)?;
    Some((drive, segs))
}

fn check_windows_canonical(target: &Path, cwd_clean: &str) -> Option<WorkspacePathCheck> {
    let canon_cwd = canonical_resolve_with_ancestor(Path::new(cwd_clean))?;
    let canon_target = canonical_resolve_with_ancestor(target)?;
    let (cwd_drive, cwd_segs) = split_windows_drive_segments(&canon_cwd)?;
    let (target_drive, target_segs) = split_windows_drive_segments(&canon_target)?;
    if cwd_drive != target_drive {
        return Some(WorkspacePathCheck::OutsideWorkspace);
    }
    if target_segs.len() >= cwd_segs.len()
        && target_segs
            .iter()
            .zip(cwd_segs.iter())
            .all(|(a, b)| a.eq_ignore_ascii_case(b))
    {
        let rel = target_segs[cwd_segs.len()..].join("/");
        let sensitive = is_sensitive_relative(&rel);
        return Some(WorkspacePathCheck::Inside {
            resolved: canon_target,
            relative: rel,
            sensitive,
        });
    }
    if target_segs.len() < cwd_segs.len() {
        Some(WorkspacePathCheck::PathEscape)
    } else {
        Some(WorkspacePathCheck::OutsideWorkspace)
    }
}

fn classify_windows_paths(raw: &str, cwd_str: &str, cwd: &Path) -> WorkspacePathCheck {
    let Some(raw_clean) = strip_verbatim_and_check_unc(raw) else {
        return WorkspacePathCheck::OutsideWorkspace;
    };
    let Some(cwd_clean) = strip_verbatim_and_check_unc(cwd_str) else {
        return WorkspacePathCheck::OutsideWorkspace;
    };

    if has_windows_drive_prefix(raw_clean) && parse_windows_drive_abs(raw_clean).is_none() {
        return WorkspacePathCheck::PathEscape;
    }

    let raw_drive = parse_windows_drive_abs(raw_clean);
    let cwd_drive = parse_windows_drive_abs(cwd_clean);
    let on_disk_windows = cfg!(windows) && std::fs::symlink_metadata(cwd).is_ok();

    let (drive, cwd_segs, target_segs, raw_is_rel) = match (raw_drive, cwd_drive) {
        (Some((rd, r_rest)), Some((cd, c_rest))) => {
            if rd != cd {
                return WorkspacePathCheck::OutsideWorkspace;
            }
            if on_disk_windows {
                return check_windows_canonical(Path::new(raw_clean), cwd_clean)
                    .unwrap_or(WorkspacePathCheck::OutsideWorkspace);
            }
            let Some(c_segs) = normalize_lexical_no_dotdot(c_rest) else {
                return WorkspacePathCheck::OutsideWorkspace;
            };
            let Some(t_segs) = normalize_lexical_no_dotdot(r_rest) else {
                return WorkspacePathCheck::PathEscape;
            };
            (rd, c_segs, t_segs, false)
        }
        (Some(_), None) => {
            return WorkspacePathCheck::OutsideWorkspace;
        }
        (None, Some((cd, c_rest))) => {
            if raw_clean.starts_with('/') || raw_clean.starts_with('\\') {
                return WorkspacePathCheck::OutsideWorkspace;
            }
            if on_disk_windows {
                return check_windows_canonical(&cwd.join(raw_clean), cwd_clean)
                    .unwrap_or(WorkspacePathCheck::PathEscape);
            }
            let Some(c_segs) = normalize_lexical_no_dotdot(c_rest) else {
                return WorkspacePathCheck::OutsideWorkspace;
            };
            let Some(r_segs) = normalize_lexical_no_dotdot(raw_clean) else {
                return WorkspacePathCheck::PathEscape;
            };
            let mut combined = c_segs.clone();
            combined.extend(r_segs);
            (cd, c_segs, combined, true)
        }
        (None, None) => return WorkspacePathCheck::OutsideWorkspace,
    };

    if target_segs.len() >= cwd_segs.len()
        && target_segs
            .iter()
            .zip(cwd_segs.iter())
            .all(|(a, b)| a.eq_ignore_ascii_case(b))
    {
        let rel = target_segs[cwd_segs.len()..].join("/");
        let mut resolved = anchor_root(Some(drive));
        for seg in &target_segs {
            resolved.push(seg);
        }
        let sensitive = is_sensitive_relative(&rel);
        WorkspacePathCheck::Inside {
            resolved,
            relative: rel,
            sensitive,
        }
    } else if raw_is_rel {
        WorkspacePathCheck::PathEscape
    } else {
        WorkspacePathCheck::OutsideWorkspace
    }
}

pub fn classify_workspace_path(raw: &str, cwd: &Path) -> WorkspacePathCheck {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_PATH_BYTES || trimmed.contains('\0') {
        return WorkspacePathCheck::OutsideWorkspace;
    }
    let Some(raw_clean) = strip_verbatim_and_check_unc(trimmed) else {
        return WorkspacePathCheck::OutsideWorkspace;
    };
    let cwd_str = cwd.to_string_lossy();
    let Some(cwd_clean) = strip_verbatim_and_check_unc(&cwd_str) else {
        return WorkspacePathCheck::OutsideWorkspace;
    };

    if parse_windows_drive_abs(cwd_clean).is_some()
        || has_windows_drive_prefix(cwd_clean)
        || has_windows_drive_prefix(raw_clean)
    {
        return classify_windows_paths(raw_clean, cwd_clean, cwd);
    }

    let raw_is_abs = raw_clean.starts_with('/');
    let raw_has_parent = raw_clean
        .replace('\\', "/")
        .split('/')
        .any(|seg| seg == "..");

    if std::fs::symlink_metadata(cwd).is_ok() {
        let Some(canon_cwd) = canonical_resolve_with_ancestor(cwd) else {
            return WorkspacePathCheck::OutsideWorkspace;
        };
        let joined = if raw_is_abs {
            PathBuf::from(raw_clean)
        } else {
            cwd.join(raw_clean)
        };
        let Some(canon_target) = canonical_resolve_with_ancestor(&joined) else {
            return if !raw_is_abs || raw_has_parent {
                WorkspacePathCheck::PathEscape
            } else {
                WorkspacePathCheck::OutsideWorkspace
            };
        };
        if let Ok(stripped) = canon_target.strip_prefix(&canon_cwd) {
            let rel = stripped.to_string_lossy().replace('\\', "/");
            let sensitive = is_sensitive_relative(&rel);
            return WorkspacePathCheck::Inside {
                resolved: canon_target,
                relative: rel,
                sensitive,
            };
        }
        return if !raw_is_abs || raw_has_parent || Path::new(raw_clean).starts_with(cwd) {
            WorkspacePathCheck::PathEscape
        } else {
            WorkspacePathCheck::OutsideWorkspace
        };
    }

    // Lexical fallback only when `cwd` does not exist on disk (e.g. unit test fixtures).
    if raw_has_parent {
        return WorkspacePathCheck::PathEscape;
    }
    if !cwd_clean.starts_with('/') {
        return WorkspacePathCheck::OutsideWorkspace;
    }
    let Some(cwd_segs) = normalize_lexical_no_dotdot(cwd_clean) else {
        return WorkspacePathCheck::OutsideWorkspace;
    };
    let target_segs = if raw_is_abs {
        let Some(segs) = normalize_lexical_no_dotdot(raw_clean) else {
            return WorkspacePathCheck::OutsideWorkspace;
        };
        segs
    } else {
        let Some(rel_segs) = normalize_lexical_no_dotdot(raw_clean) else {
            return WorkspacePathCheck::PathEscape;
        };
        let mut combined = cwd_segs.clone();
        combined.extend(rel_segs);
        combined
    };

    if target_segs.len() >= cwd_segs.len() && target_segs[..cwd_segs.len()] == cwd_segs[..] {
        let rel = target_segs[cwd_segs.len()..].join("/");
        let mut resolved = PathBuf::from("/");
        for seg in &target_segs {
            resolved.push(seg);
        }
        let sensitive = is_sensitive_relative(&rel);
        WorkspacePathCheck::Inside {
            resolved,
            relative: rel,
            sensitive,
        }
    } else {
        WorkspacePathCheck::OutsideWorkspace
    }
}

/// Returns `true` strictly when `raw` resolves inside canonicalized `cwd`.
pub fn path_in_workspace(raw: &str, cwd: &Path) -> bool {
    matches!(
        classify_workspace_path(raw, cwd),
        WorkspacePathCheck::Inside { .. }
    )
}

pub fn permission_path(params: &Value) -> Option<String> {
    params
        .pointer("/toolCall/locations/0/path")
        .or_else(|| params.pointer("/toolCall/rawInput/path"))
        .or_else(|| params.pointer("/locations/0/path"))
        .or_else(|| params.pointer("/rawInput/path"))
        .or_else(|| params.get("path"))
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

/// Maps ACP permission request parameters onto the closed 6-element `toolKind`
/// vocabulary required by `architecture/src/lib/integrations/acp-activity.ts`.
pub fn classify_permission_tool_kind(params: &Value) -> &'static str {
    let raw = params
        .pointer("/toolCall/kind")
        .or_else(|| params.pointer("/toolCall/name"))
        .or_else(|| params.get("toolKind"))
        .or_else(|| params.get("kind"))
        .or_else(|| params.get("toolName"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    match raw.as_str() {
        "read" | "view" | "grep" | "glob" | "search" | "list" | "open" => "read",
        "write" | "delete" | "move" | "create" => "write",
        "edit" | "patch" | "replace" => "edit",
        "command" | "bash" | "shell" | "terminal" => "command",
        "execute" | "exec" | "run" => "execute",
        "" if params.pointer("/toolCall/rawInput/command").is_some()
            || params.pointer("/toolCall/rawInput/cmd").is_some()
            || params.pointer("/rawInput/command").is_some()
            || params.pointer("/rawInput/cmd").is_some()
            || params.get("command").is_some() =>
        {
            "command"
        }
        _ => "other",
    }
}

pub fn permission_category_for_tool_kind(tool_kind: &str) -> &'static str {
    match tool_kind {
        "read" => "read",
        "write" | "edit" => "write",
        "command" | "execute" => "command",
        _ => "permission",
    }
}

pub fn extract_permission_options(params: &Value) -> (Vec<PermissionOptionDto>, bool) {
    let raw_items = params.get("options").and_then(|v| v.as_array());
    let had_harness_options = raw_items.is_some_and(|items| !items.is_empty());
    let parsed: Vec<PermissionOptionDto> = raw_items
        .map(|items| {
            items
                .iter()
                .take(MAX_OPTIONS)
                .filter_map(|opt| {
                    let option_id = opt
                        .get("optionId")
                        .or_else(|| opt.get("id"))
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && s.len() <= 80)?
                        .to_string();
                    let label = opt
                        .get("label")
                        .or_else(|| opt.get("name"))
                        .and_then(|v| v.as_str())
                        .map(|s| s.chars().take(80).collect::<String>())
                        .filter(|s| !s.is_empty());
                    let kind = opt
                        .get("kind")
                        .and_then(|v| v.as_str())
                        .map(|s| s.chars().take(40).collect::<String>())
                        .filter(|s| !s.is_empty());
                    let dto = PermissionOptionDto {
                        option_id,
                        label,
                        kind,
                    };
                    // Nous never offers or auto-selects `allow_always` / always-approve
                    // options from an ACP adapter (e.g. Claude's `allow-with-updates`
                    // or `exit-plan-bypass`).
                    if is_allow_always_option(&dto) {
                        None
                    } else {
                        Some(dto)
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    if had_harness_options {
        return (parsed, true);
    }

    (
        vec![
            PermissionOptionDto {
                option_id: "allow_once".into(),
                label: Some("Approve".into()),
                kind: Some("allow_once".into()),
            },
            PermissionOptionDto {
                option_id: "reject_once".into(),
                label: Some("Decline".into()),
                kind: Some("reject_once".into()),
            },
        ],
        false,
    )
}

pub(crate) fn is_allow_always_option(opt: &PermissionOptionDto) -> bool {
    let kind_lower = opt.kind.as_deref().unwrap_or("").to_ascii_lowercase();
    let id_lower = opt.option_id.to_ascii_lowercase();
    kind_lower == "allow_always"
        || kind_lower == "allow-always"
        || id_lower == "allow_always"
        || id_lower == "allow-always"
        || id_lower.contains("allow_always")
        || id_lower.contains("allow-always")
        || id_lower.contains("always_allow")
        || id_lower.contains("always-allow")
        || id_lower.contains("bypass")
}

fn is_reject_option(opt: &PermissionOptionDto) -> bool {
    let kind_lower = opt.kind.as_deref().unwrap_or("").to_ascii_lowercase();
    let id_lower = opt.option_id.to_ascii_lowercase();
    kind_lower.contains("reject")
        || kind_lower.contains("deny")
        || kind_lower.contains("cancel")
        || id_lower.contains("reject")
        || id_lower.contains("deny")
        || id_lower.contains("decline")
        || id_lower.contains("cancel")
}

fn is_allow_once_option(opt: &PermissionOptionDto) -> bool {
    if is_allow_always_option(opt) || is_reject_option(opt) {
        return false;
    }
    let kind_lower = opt.kind.as_deref().unwrap_or("").to_ascii_lowercase();
    let id_lower = opt.option_id.to_ascii_lowercase();
    kind_lower == "allow_once"
        || kind_lower == "allow-once"
        || id_lower == "allow_once"
        || id_lower == "allow-once"
        || id_lower.contains("allow_once")
        || id_lower.contains("allow-once")
}

fn is_allow_option(opt: &PermissionOptionDto) -> bool {
    if is_reject_option(opt) || is_allow_always_option(opt) {
        return false;
    }
    let kind_lower = opt.kind.as_deref().unwrap_or("").to_ascii_lowercase();
    let id_lower = opt.option_id.to_ascii_lowercase();
    kind_lower.contains("allow") || id_lower.contains("allow") || id_lower.contains("approve")
}

fn pick_allow_outcome(options: &[PermissionOptionDto], options_from_harness: bool) -> Value {
    if !options_from_harness {
        return json!({ "outcome": { "outcome": "selected", "optionId": "allow_once" } });
    }
    let chosen = options
        .iter()
        .find(|opt| is_allow_once_option(opt))
        .or_else(|| options.iter().find(|opt| is_allow_option(opt)))
        .or_else(|| {
            options
                .iter()
                .find(|opt| !is_reject_option(opt) && !is_allow_always_option(opt))
        });

    match chosen {
        Some(opt) => json!({ "outcome": { "outcome": "selected", "optionId": opt.option_id } }),
        None => json!({ "outcome": { "outcome": "cancelled" } }),
    }
}

fn pick_deny_outcome(options: &[PermissionOptionDto], options_from_harness: bool) -> Value {
    if !options_from_harness {
        return json!({ "outcome": { "outcome": "cancelled" } });
    }
    let chosen = options
        .iter()
        .find(|opt| {
            opt.kind
                .as_deref()
                .unwrap_or("")
                .eq_ignore_ascii_case("reject_once")
        })
        .or_else(|| options.iter().find(|opt| is_reject_option(opt)));

    match chosen {
        Some(opt) => json!({ "outcome": { "outcome": "selected", "optionId": opt.option_id } }),
        None => json!({ "outcome": { "outcome": "cancelled" } }),
    }
}

pub fn permission_target_preview(params: &Value, relative: Option<&str>) -> String {
    if let Some(rel) = relative {
        let preview = if rel.is_empty() { "." } else { rel };
        return preview.chars().take(120).collect();
    }
    let raw_cmd = params
        .pointer("/toolCall/rawInput/command")
        .or_else(|| params.pointer("/toolCall/rawInput/cmd"))
        .or_else(|| params.pointer("/rawInput/command"))
        .or_else(|| params.pointer("/rawInput/cmd"))
        .or_else(|| params.get("command"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let single_line = raw_cmd.lines().next().unwrap_or("").trim();
    single_line.chars().take(120).collect()
}

/// Evaluate an incoming ACP `session/request_permission` payload against
/// workspace containment, sensitive-file safeguards, operator policy, and
/// bounded thread grants.
pub fn evaluate_permission(
    params: &Value,
    cwd: &Path,
    policy: &PermissionPolicy,
    grants: &mut ThreadGrantMap,
    execution_id: &str,
    now: Instant,
) -> EvaluationOutcome {
    let tool_kind = classify_permission_tool_kind(params);
    let (options, options_from_harness) = extract_permission_options(params);

    if let Some(raw_path) = permission_path(params) {
        match classify_workspace_path(&raw_path, cwd) {
            WorkspacePathCheck::OutsideWorkspace => {
                return EvaluationOutcome {
                    evaluation: PermissionEvaluation::Denied {
                        reason_code: "outside_workspace",
                        outcome_json: pick_deny_outcome(&options, options_from_harness),
                    },
                    tool_kind,
                    expired_thread_grant: false,
                };
            }
            WorkspacePathCheck::PathEscape => {
                return EvaluationOutcome {
                    evaluation: PermissionEvaluation::Denied {
                        reason_code: "path_escape",
                        outcome_json: pick_deny_outcome(&options, options_from_harness),
                    },
                    tool_kind,
                    expired_thread_grant: false,
                };
            }
            WorkspacePathCheck::Inside {
                relative,
                sensitive: true,
                ..
            } => {
                // OQ-3 safe default: in-workspace sensitive files NEVER auto-allow
                // and never consume blanket thread grants.
                return EvaluationOutcome {
                    evaluation: PermissionEvaluation::AskUser {
                        reason_code: "sensitive_file",
                        category: permission_category_for_tool_kind(tool_kind),
                        target: permission_target_preview(params, Some(&relative)),
                        allow_thread_option: false,
                        options_from_harness,
                        options,
                    },
                    tool_kind,
                    expired_thread_grant: false,
                };
            }
            WorkspacePathCheck::Inside {
                relative,
                sensitive: false,
                ..
            } => {
                let needs_write_prompt =
                    policy.ask_all_writes && matches!(tool_kind, "write" | "edit");
                if policy.auto_allow_workspace && !needs_write_prompt {
                    return EvaluationOutcome {
                        evaluation: PermissionEvaluation::Allowed {
                            reason_code: "inside_workspace",
                            outcome_json: pick_allow_outcome(&options, options_from_harness),
                        },
                        tool_kind,
                        expired_thread_grant: false,
                    };
                }

                let grant_check = grants.check_and_consume(execution_id, tool_kind, now);
                if grant_check == GrantCheck::Valid {
                    return EvaluationOutcome {
                        evaluation: PermissionEvaluation::Allowed {
                            reason_code: "thread_allow_used",
                            outcome_json: pick_allow_outcome(&options, options_from_harness),
                        },
                        tool_kind,
                        expired_thread_grant: false,
                    };
                }
                return EvaluationOutcome {
                    evaluation: PermissionEvaluation::AskUser {
                        reason_code: "inside_workspace",
                        category: permission_category_for_tool_kind(tool_kind),
                        target: permission_target_preview(params, Some(&relative)),
                        allow_thread_option: true,
                        options_from_harness,
                        options,
                    },
                    tool_kind,
                    expired_thread_grant: grant_check == GrantCheck::Expired,
                };
            }
        }
    }

    // Pathless / shell request (Decision 5).
    let grant_check = grants.check_and_consume(execution_id, tool_kind, now);
    if grant_check == GrantCheck::Valid {
        return EvaluationOutcome {
            evaluation: PermissionEvaluation::Allowed {
                reason_code: "thread_allow_used",
                outcome_json: pick_allow_outcome(&options, options_from_harness),
            },
            tool_kind,
            expired_thread_grant: false,
        };
    }

    let expired_thread_grant = grant_check == GrantCheck::Expired;
    let evaluation = if policy.ask_pathless_commands {
        PermissionEvaluation::AskUser {
            reason_code: "unresolved_target",
            category: permission_category_for_tool_kind(tool_kind),
            target: permission_target_preview(params, None),
            allow_thread_option: true,
            options_from_harness,
            options,
        }
    } else {
        PermissionEvaluation::Denied {
            reason_code: "unresolved_target",
            outcome_json: pick_deny_outcome(&options, options_from_harness),
        }
    };

    EvaluationOutcome {
        evaluation,
        tool_kind,
        expired_thread_grant,
    }
}

pub(in crate::acp) fn resolve_user_permission_choice(
    entry: &PendingPermissionEntry,
    option_id: &str,
    allow_in_thread: bool,
) -> Result<(PermissionResolution, bool), &'static str> {
    let trimmed = option_id.trim();
    if trimmed.is_empty() || trimmed.len() > 80 {
        return Err("invalid_option");
    }
    let lower = trimmed.to_ascii_lowercase();

    let (is_allow, outcome_json) = if let Some(exact) = entry
        .options
        .iter()
        .find(|opt| opt.option_id == trimmed)
    {
        if is_allow_always_option(exact) {
            return Err("invalid_option");
        }
        let allow = !is_reject_option(exact);
        let outcome = if entry.options_from_harness || allow {
            json!({ "outcome": { "outcome": "selected", "optionId": exact.option_id } })
        } else {
            json!({ "outcome": { "outcome": "cancelled" } })
        };
        (allow, outcome)
    } else if matches!(lower.as_str(), "cancel" | "cancelled") {
        (false, json!({ "outcome": { "outcome": "cancelled" } }))
    } else if matches!(lower.as_str(), "reject" | "deny" | "decline") {
        (
            false,
            pick_deny_outcome(&entry.options, entry.options_from_harness),
        )
    } else if matches!(lower.as_str(), "allow" | "approve") {
        (
            true,
            pick_allow_outcome(&entry.options, entry.options_from_harness),
        )
    } else {
        return Err("invalid_option");
    };

    if is_allow {
        let should_grant_thread = allow_in_thread && entry.allow_thread_option;
        let reason_code = if should_grant_thread {
            "thread_allow_granted"
        } else {
            "user_allowed"
        };
        Ok((
            PermissionResolution::Resolved {
                outcome_json,
                decision: "allowed",
                reason_code,
            },
            should_grant_thread,
        ))
    } else {
        Ok((
            PermissionResolution::Resolved {
                outcome_json,
                decision: "denied",
                reason_code: "user_denied",
            },
            false,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn lexical_and_windows_drive_letter_containment_handles_valid_and_escape_paths() {
        let unix_cwd = Path::new("/work/nous");
        assert!(path_in_workspace("src/a.rs", unix_cwd));
        assert!(path_in_workspace("/work/nous/src/a.rs", unix_cwd));
        assert!(!path_in_workspace("../x", unix_cwd));
        assert!(!path_in_workspace("/etc/passwd", unix_cwd));
        assert!(!path_in_workspace("/work/nous-other/a.rs", unix_cwd));
        assert!(!path_in_workspace(r"D:\x", unix_cwd));
        assert!(!path_in_workspace(r"\\srv\share\x", unix_cwd));
        assert!(!path_in_workspace("//srv/share/x", unix_cwd));
        assert!(!path_in_workspace("src/\0evil.rs", unix_cwd));

        let win_cwd = Path::new(r"c:\work\nous");
        assert!(path_in_workspace(r"C:\Work\Nous\src\a.rs", win_cwd));
        assert!(path_in_workspace(r"\\?\C:\Work\Nous\src\a.rs", win_cwd));
        assert!(path_in_workspace(r"src\a.rs", win_cwd));
        assert!(!path_in_workspace(r"D:\x", win_cwd));
        assert!(!path_in_workspace(r"C:\Work\Nous-Other\a.rs", win_cwd));
        assert!(!path_in_workspace(r"..\secret.txt", win_cwd));
        assert!(!path_in_workspace(r"\\srv\share\file.txt", win_cwd));
        assert!(!path_in_workspace(r"\\?\UNC\srv\share\file.txt", win_cwd));
        assert!(!path_in_workspace(r"C:relative.txt", win_cwd));
    }

    #[cfg(unix)]
    #[test]
    fn tempfile_symlinks_and_deepest_existing_ancestor_block_escapes() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().expect("create tempdir");
        let real_cwd = dir.path().join("workspace");
        let outside = dir.path().join("outside");
        std::fs::create_dir_all(real_cwd.join("src")).expect("create src");
        std::fs::create_dir_all(&outside).expect("create outside");
        std::fs::write(real_cwd.join("src/a.rs"), b"fn a() {}").expect("write a.rs");
        std::fs::write(outside.join("secret.txt"), b"top-secret").expect("write secret");

        let link_escape_file = real_cwd.join("leak.txt");
        symlink(outside.join("secret.txt"), &link_escape_file).expect("symlink file");

        let link_escape_dir = real_cwd.join("escape_dir");
        symlink(&outside, &link_escape_dir).expect("symlink dir");

        let dangling_escape_dir = real_cwd.join("dangling_dir");
        symlink(outside.join("future_dir"), &dangling_escape_dir).expect("dangling symlink");

        let link_inside_dir = real_cwd.join("src_alias");
        symlink(real_cwd.join("src"), &link_inside_dir).expect("inside symlink");

        let link_cwd = dir.path().join("cwd_link");
        symlink(&real_cwd, &link_cwd).expect("cwd symlink");

        assert!(path_in_workspace("src/a.rs", &real_cwd));
        assert!(path_in_workspace("src/new_file.rs", &real_cwd));
        assert!(path_in_workspace(
            real_cwd.join("src/a.rs").to_str().unwrap(),
            &link_cwd
        ));
        assert!(path_in_workspace("src_alias/new_nested/file.rs", &real_cwd));

        assert_eq!(
            classify_workspace_path("leak.txt", &real_cwd),
            WorkspacePathCheck::PathEscape
        );
        // Uncreated file under an existing symlinked subdir escaping cwd MUST fail closed.
        assert_eq!(
            classify_workspace_path("escape_dir/new_sub/new_file.rs", &real_cwd),
            WorkspacePathCheck::PathEscape
        );
        // Dangling symlink pointing outside cwd MUST also fail closed.
        assert_eq!(
            classify_workspace_path("dangling_dir/new_file.rs", &real_cwd),
            WorkspacePathCheck::PathEscape
        );
        // Symlinked subdir + parent traversal escaping cwd MUST fail closed.
        assert_eq!(
            classify_workspace_path("escape_dir/../outside/secret.txt", &real_cwd),
            WorkspacePathCheck::PathEscape
        );
        // Uncreated path tail containing `..` fails closed even lexically.
        assert_eq!(
            classify_workspace_path("uncreated_dir/../src/a.rs", &real_cwd),
            WorkspacePathCheck::PathEscape
        );
        assert_eq!(
            classify_workspace_path(outside.join("secret.txt").to_str().unwrap(), &real_cwd),
            WorkspacePathCheck::OutsideWorkspace
        );
    }

    #[test]
    fn sensitive_files_inside_workspace_require_ask_user_and_outside_stay_denied() {
        let dir = tempfile::tempdir().expect("create tempdir");
        let cwd = dir.path().join("repo");
        std::fs::create_dir_all(cwd.join("certs")).expect("create certs");

        let policy = PermissionPolicy::default();
        let mut grants = ThreadGrantMap::default();
        let now = Instant::now();
        grants.grant("exec-1", "read", now);
        grants.grant("exec-1", "write", now);

        for sensitive_rel in [
            ".env",
            ".env.local",
            ".git",
            ".git/hooks",
            ".git/hooks/pre-commit",
            ".git/config",
            ".npmrc",
            "packages/app/.npmrc",
            ".pypirc",
            ".netrc",
            "id_rsa",
            "id_rsa.pub",
            "id_ed25519",
            "keys/id_ed25519_ci",
            "id_ecdsa",
            "keys/id_ecdsa_sk",
            "certs/server.pem",
            "certs/private.key",
            "certs/client.p12",
            "certs/windows.pfx",
            "certs/trust.jks",
            "certs/release.keystore",
            "config/my_secret.json",
            "auth/credentials.toml",
        ] {
            for tool_kind in ["read", "write"] {
                let params = json!({
                    "toolCall": { "kind": tool_kind, "locations": [{ "path": sensitive_rel }] },
                    "options": [{ "optionId": "allow_once", "kind": "allow_once" }, { "optionId": "reject_once", "kind": "reject_once" }]
                });
                let out = evaluate_permission(&params, &cwd, &policy, &mut grants, "exec-1", now);
                match out.evaluation {
                    PermissionEvaluation::AskUser {
                        reason_code,
                        allow_thread_option,
                        ..
                    } => {
                        assert_eq!(reason_code, "sensitive_file", "{tool_kind} {sensitive_rel}");
                        assert!(!allow_thread_option, "{tool_kind} {sensitive_rel}");
                    }
                    other => panic!(
                        "expected AskUser for {tool_kind} {sensitive_rel}, got {other:?}"
                    ),
                }
            }
        }

        // Verify fail-closed interactive prompt timeout remains 60s.
        assert_eq!(PERMISSION_PROMPT_TIMEOUT, Duration::from_secs(60));

        // Non-sensitive dotfiles/paths like `.gitignore` and `.github/` remain auto-allowed.
        for normal_rel in [".gitignore", ".github/workflows/ci.yml", "src/main.rs"] {
            let params = json!({
                "toolCall": { "kind": "read", "locations": [{ "path": normal_rel }] },
                "options": [{ "optionId": "allow_once", "kind": "allow_once" }, { "optionId": "reject_once", "kind": "reject_once" }]
            });
            let out = evaluate_permission(&params, &cwd, &policy, &mut grants, "exec-1", now);
            assert!(
                matches!(
                    out.evaluation,
                    PermissionEvaluation::Allowed {
                        reason_code: "inside_workspace",
                        ..
                    }
                ),
                "expected inside_workspace auto-allow for {normal_rel}, got {:?}",
                out.evaluation
            );
        }

        // Outside-workspace sensitive file MUST stay Denied, never AskUser.
        let outside_env = json!({
            "toolCall": { "kind": "read", "locations": [{ "path": "../.env" }] },
            "options": [{ "optionId": "allow_once", "kind": "allow_once" }, { "optionId": "reject_once", "kind": "reject_once" }]
        });
        let outside_out =
            evaluate_permission(&outside_env, &cwd, &policy, &mut grants, "exec-1", now);
        assert!(matches!(
            outside_out.evaluation,
            PermissionEvaluation::Denied {
                reason_code: "path_escape",
                ..
            }
        ));
    }

    #[test]
    fn canonical_resolve_fails_closed_when_canonicalize_errors_on_existing_entry() {
        let dir = tempfile::tempdir().expect("create tempdir");
        let existing = dir.path().join("existing.txt");
        std::fs::write(&existing, b"hello").expect("write existing");

        // Sanity check: normal std::fs::canonicalize succeeds.
        assert!(canonical_resolve_with_ancestor(&existing).is_some());

        // When canonicalize fails on the existing entry, fail closed with None
        // instead of falling back to the uncanonicalized candidate path.
        let result = canonical_resolve_with_ancestor_with(&existing, |p| {
            if p.file_name() == existing.file_name() {
                Err(std::io::Error::new(
                    ErrorKind::PermissionDenied,
                    "simulated canonicalize failure",
                ))
            } else {
                std::fs::canonicalize(p)
            }
        });
        assert_eq!(result, None);
    }

    #[test]
    fn pathless_command_asks_user_and_respects_thread_allow_ttl_and_max_uses() {
        let dir = tempfile::tempdir().expect("create tempdir");
        let cwd = dir.path();
        let policy = PermissionPolicy::default();
        let mut grants = ThreadGrantMap::default();
        let t0 = Instant::now();

        let shell_req = json!({
            "toolCall": {
                "kind": "command",
                "title": "Run tests",
                "rawInput": { "command": "cargo test" }
            },
            "options": [
                { "optionId": "allow_once", "kind": "allow_once" },
                { "optionId": "reject_once", "kind": "reject_once" }
            ]
        });

        let first = evaluate_permission(&shell_req, cwd, &policy, &mut grants, "exec-1", t0);
        assert!(matches!(
            first.evaluation,
            PermissionEvaluation::AskUser {
                reason_code: "unresolved_target",
                allow_thread_option: true,
                ..
            }
        ));

        // Simulate user approving with `allow_in_thread = true`.
        let (tx, _rx) = mpsc::channel();
        let pending = PendingPermissionEntry {
            execution_id: "exec-1".into(),
            harness: "grok-build".into(),
            tool_kind: "command",
            category: "command",
            title: "Run tests".into(),
            target: "cargo test".into(),
            reason_code: "unresolved_target",
            allow_thread_option: true,
            options_from_harness: true,
            options: vec![PermissionOptionDto {
                option_id: "allow_once".into(),
                label: Some("Approve".into()),
                kind: Some("allow_once".into()),
            }],
            sender: tx,
        };
        let (res, granted) = resolve_user_permission_choice(&pending, "allow_once", true)
            .expect("valid user choice");
        assert!(granted);
        assert!(matches!(
            res,
            PermissionResolution::Resolved {
                reason_code: "thread_allow_granted",
                decision: "allowed",
                ..
            }
        ));
        grants.grant("exec-1", "command", t0);

        // Up to THREAD_ALLOW_MAX_USES (25) uses succeed as `thread_allow_used`.
        for use_idx in 1..=THREAD_ALLOW_MAX_USES {
            let out = evaluate_permission(&shell_req, cwd, &policy, &mut grants, "exec-1", t0);
            assert!(
                matches!(
                    out.evaluation,
                    PermissionEvaluation::Allowed {
                        reason_code: "thread_allow_used",
                        ..
                    }
                ),
                "expected thread_allow_used on use {use_idx}"
            );
            assert!(!out.expired_thread_grant);
        }

        // Use #26 expires the grant and prompts again while marking expired_thread_grant.
        let use_26 = evaluate_permission(&shell_req, cwd, &policy, &mut grants, "exec-1", t0);
        assert!(use_26.expired_thread_grant);
        assert!(matches!(
            use_26.evaluation,
            PermissionEvaluation::AskUser {
                reason_code: "unresolved_target",
                ..
            }
        ));

        // Grant again and verify 30m (1800s) TTL expiration.
        grants.grant("exec-1", "command", t0);
        let after_ttl = evaluate_permission(
            &shell_req,
            cwd,
            &policy,
            &mut grants,
            "exec-1",
            t0 + THREAD_ALLOW_TTL,
        );
        assert!(after_ttl.expired_thread_grant);
        assert!(matches!(
            after_ttl.evaluation,
            PermissionEvaluation::AskUser {
                reason_code: "unresolved_target",
                ..
            }
        ));

        // Thread grant for "command" does NOT apply to a different toolKind or executionId,
        // and NEVER overrides outside_workspace.
        grants.grant("exec-1", "edit", t0);
        let outside_edit = json!({
            "toolCall": { "kind": "edit", "locations": [{ "path": "/etc/passwd" }] }
        });
        let denied = evaluate_permission(&outside_edit, cwd, &policy, &mut grants, "exec-1", t0);
        assert!(matches!(
            denied.evaluation,
            PermissionEvaluation::Denied {
                reason_code: "outside_workspace",
                ..
            }
        ));
    }
}
