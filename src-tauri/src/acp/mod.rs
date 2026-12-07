//! ACP desk for a local coding CLI.
//!
//! Speaks the Agent Client Protocol over stdio to one allowlisted binary:
//! - `NOUS_HARNESS=cursor-agent` (default) runs `cursor-agent acp`.
//! - `NOUS_HARNESS=grok-build` runs `grok agent stdio`.
//! - `NOUS_HARNESS=agy` runs `agy acp`.
//!
//! `claude-code` is not driven here.
//!
//! Live text stays in this process and is emitted to the operator window.
//! PostgreSQL receives only the bounded activity the TypeScript mapper accepts.

pub mod commands;
pub mod context_bridge;
pub(crate) mod harnesses;
pub mod permissions;
pub(crate) mod protocol;
pub mod stderr_ring;

use crate::endpoint::LocalAdmissionAuthority;
use context_bridge::{
    fetch_first_prompt_k5_context, is_k5_context_echo, ContextStatusDto, K5_START_CONTEXT_TIMEOUT,
};
use harnesses::cursor::cursor_model_from_env;
use harnesses::grok::grok_model_from_env;
use harnesses::{driver_named, initial_kind, AuthChoice, HarnessDriver, ALL_HARNESSES};
use permissions::{
    evaluate_permission, policy_change_fact, resolve_user_permission_choice, PendingPermissionDto,
    PendingPermissionEntry, PermissionEvaluation, PermissionPolicy, PermissionResolution,
    ThreadGrantMap, PERMISSION_PROMPT_TIMEOUT,
};
use protocol::{
    classify_tool_category, clip, extract_message_id, push_message, push_message_with_id,
    relative_location, tool_diff, tool_sha, tool_target, TEXT_LIMIT,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};
use stderr_ring::{pump_stderr, StderrRing};
use tauri::{AppHandle, Emitter};

const OPERATOR: &str = crate::ipc::OPERATOR_WINDOW_LABEL;
const PROMPT_LIMIT: usize = 4_000;
pub const GROK_PERMISSION_WATCHDOG_SECS: u64 = 20;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelChoice {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelState {
    pub current: String,
    pub options: Vec<ModelChoice>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigOptionChoiceDto {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigOptionDto {
    pub id: String,
    pub label: String,
    pub category: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_value: Option<String>,
    pub options: Vec<ConfigOptionChoiceDto>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessCard {
    pub kind: String,
    pub label: String,
    pub installed: bool,
    pub version: String,
    pub signed_in: Option<bool>,
    pub auth_hint: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpReply {
    pub ok: bool,
    pub reason: Option<String>,
    pub execution_id: Option<String>,
    pub harness: Option<String>,
    pub status: Option<String>,
}

impl AcpReply {
    pub fn failure(reason: &str) -> Self {
        Self {
            ok: false,
            reason: Some(reason.to_string()),
            execution_id: None,
            harness: None,
            status: None,
        }
    }

    pub(in crate::acp) fn success(
        execution_id: Option<String>,
        harness: &str,
        status: &str,
    ) -> Self {
        Self {
            ok: true,
            reason: None,
            execution_id,
            harness: Some(harness.to_string()),
            status: Some(status.to_string()),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub role: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolRow {
    pub id: String,
    pub name: String,
    pub category: String,
    pub title: String,
    pub status: String,
    pub target: String,
    pub diff: String,
    pub sha: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanRow {
    pub title: String,
    pub status: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRow {
    pub path: String,
    pub status: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSnapshot {
    pub execution_id: String,
    pub title: String,
    pub status: String,
    pub harness: String,
    pub messages: Vec<Message>,
    pub tools: Vec<ToolRow>,
    pub plan: Vec<PlanRow>,
    pub files: Vec<FileRow>,
    pub usage: String,
    pub opened_files: Vec<FileRow>,
    pub edited_files: Vec<FileRow>,
    pub base_sha: Option<String>,
    pub head_sha: Option<String>,
    pub thinking_active: bool,
    pub thinking_ms: u64,
    pub config_options: Vec<ConfigOptionDto>,
}

pub(in crate::acp) struct Thread {
    pub(in crate::acp) execution_id: String,
    pub(in crate::acp) acp_session_id: String,
    pub(in crate::acp) harness: String,
    pub(in crate::acp) title: String,
    pub(in crate::acp) status: String,
    pub(in crate::acp) messages: Vec<Message>,
    pub(in crate::acp) tools: Vec<ToolRow>,
    pub(in crate::acp) plan: Vec<PlanRow>,
    pub(in crate::acp) files: Vec<FileRow>,
    pub(in crate::acp) opened_files: Vec<FileRow>,
    pub(in crate::acp) edited_files: Vec<FileRow>,
    pub(in crate::acp) base_sha: Option<String>,
    pub(in crate::acp) head_sha: Option<String>,
    pub(in crate::acp) thinking_active: bool,
    pub(in crate::acp) thinking_ms: u64,
    pub(in crate::acp) thinking_started_at: Option<Instant>,
    pub(in crate::acp) config_options: Vec<ConfigOptionDto>,
    pub(in crate::acp) uses_modes: bool,
    pub(in crate::acp) first_prompt_dispatched: bool,
    pub(in crate::acp) k5_attached: bool,
    pub(in crate::acp) k5_capsule_id: Option<String>,
    pub(in crate::acp) usage: String,
    pub(in crate::acp) agent_bytes: usize,
    pub(in crate::acp) pending_stop_reason: Option<String>,
    pub(in crate::acp) queued_prompts: usize,
    pub(in crate::acp) unconsumed_user_prompt: Option<String>,
    pub(in crate::acp) consumed_prompt_message_id: Option<String>,
    pub(in crate::acp) active_prompt_rpc_id: Option<i64>,
    pub(in crate::acp) watchdog_tripped: bool,
    /// True from the moment `resume` sends `session/load` until that response
    /// returns or the replay goes idle. Replay lines still update the thread.
    pub(in crate::acp) loading_session: bool,
}

#[derive(Clone, Debug)]
pub(in crate::acp) struct GrokWatchdogState {
    pub(in crate::acp) armed_token: u64,
    pub(in crate::acp) last_activity_at: Instant,
}

struct StderrTap<R> {
    inner: R,
    runtime: Weak<AcpRuntime>,
    tail: String,
}

impl<R: Read> Read for StderrTap<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let count = self.inner.read(buf)?;
        if count > 0 {
            let chunk = String::from_utf8_lossy(&buf[..count]).to_ascii_lowercase();
            self.tail.push_str(&chunk);
            if self.tail.len() > 512 {
                let mut start = self.tail.len() - 256;
                while start < self.tail.len() && !self.tail.is_char_boundary(start) {
                    start += 1;
                }
                self.tail.drain(..start);
            }
            if stderr_indicates_interactive_prompt(&self.tail) {
                if let Some(runtime) = self.runtime.upgrade() {
                    runtime.check_stderr_hint(&self.tail);
                }
            }
        }
        Ok(count)
    }
}

fn stderr_indicates_interactive_prompt(lower: &str) -> bool {
    [
        "[y/n]",
        "(y/n)",
        "(yes/no)",
        "[yes/no]",
        "approve?",
        "allow?",
        "confirm?",
        "continue?",
        "press y",
        "press enter to confirm",
        "requires approval",
        "awaiting approval",
        "waiting for confirmation",
        "interactive prompt",
    ]
    .iter()
    .any(|hint| lower.contains(hint))
}

fn initial_model_for_harness(harness: &str) -> String {
    match harness {
        "grok-build" => grok_model_from_env(),
        "cursor-agent" => cursor_model_from_env(),
        _ => String::new(),
    }
}

pub(in crate::acp) struct Shared {
    pub(in crate::acp) stdin: Mutex<Option<std::process::ChildStdin>>,
    pub(in crate::acp) pending: Mutex<HashMap<i64, Sender<Value>>>,
    pub(in crate::acp) threads: Mutex<Vec<Thread>>,
    pub(in crate::acp) child: Mutex<Option<Child>>,
    pub(in crate::acp) stderr: Arc<Mutex<StderrRing>>,
    pub(in crate::acp) next_id: Mutex<i64>,
    pub(in crate::acp) generation: Mutex<u64>,
    pub(in crate::acp) meta: Mutex<Meta>,
    pub(in crate::acp) app: Mutex<Option<AppHandle>>,
    pub(in crate::acp) permission_policy: Mutex<PermissionPolicy>,
    pub(in crate::acp) thread_grants: Mutex<ThreadGrantMap>,
    pub(in crate::acp) pending_permissions: Mutex<HashMap<String, PendingPermissionEntry>>,
    pub(in crate::acp) permission_timeout: Mutex<Duration>,
    pub(in crate::acp) k5_context_timeout: Mutex<Duration>,
    pub(in crate::acp) grok_watchdog_timeout: Mutex<Duration>,
    pub(in crate::acp) grok_watchdogs: Mutex<HashMap<String, GrokWatchdogState>>,
    pub(in crate::acp) next_watchdog_token: Mutex<u64>,
    #[cfg(test)]
    pub(in crate::acp) recorded_for_test: Mutex<Vec<Value>>,
    #[cfg(test)]
    pub(in crate::acp) emitted_for_test: Mutex<Vec<Value>>,
    #[cfg(test)]
    pub(in crate::acp) admission_endpoint_for_test: Mutex<Option<PathBuf>>,
    #[cfg(test)]
    pub(in crate::acp) session_load_timeout: Mutex<Duration>,
}

pub(in crate::acp) struct Meta {
    pub(in crate::acp) harness: String,
    pub(in crate::acp) model: String,
    pub(in crate::acp) models: Vec<ModelChoice>,
    pub(in crate::acp) ready: bool,
    pub(in crate::acp) reason: Option<String>,
    pub(in crate::acp) session_token: String,
    pub(in crate::acp) cwd: PathBuf,
}

pub struct AcpRuntime {
    pub(in crate::acp) shared: Shared,
}

#[derive(Debug)]
pub(in crate::acp) enum ReapOutcome {
    NoChild,
    Reaped(#[allow(dead_code)] ExitStatus),
    TimedOut,
}

pub(in crate::acp) fn reap_child(child: &mut Option<Child>, deadline: Duration) -> ReapOutcome {
    let Some(mut child) = child.take() else {
        return ReapOutcome::NoChild;
    };
    match child.try_wait() {
        Ok(Some(status)) => return ReapOutcome::Reaped(status),
        Ok(None) => {}
        Err(_) => return ReapOutcome::TimedOut,
    }
    let _ = child.kill();
    let expires = Instant::now() + deadline;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return ReapOutcome::Reaped(status),
            Ok(None) => {
                if Instant::now() >= expires {
                    return ReapOutcome::TimedOut;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => return ReapOutcome::TimedOut,
        }
    }
}

fn resolve_binary(names: &[&str]) -> Option<PathBuf> {
    let path = std::env::var("PATH").unwrap_or_default();
    let separator = if cfg!(windows) { ';' } else { ':' };
    for dir in path.split(separator).take(128) {
        if dir.is_empty() {
            continue;
        }
        for name in names {
            let candidate = Path::new(dir).join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
            if cfg!(windows) {
                let exe = Path::new(dir).join(format!("{name}.exe"));
                if exe.is_file() {
                    return Some(exe);
                }
            }
        }
    }
    None
}

fn harness_cwd() -> PathBuf {
    if let Ok(value) = std::env::var("NOUS_HARNESS_CWD") {
        let path = PathBuf::from(&value);
        if path.is_absolute() && path.is_dir() {
            return path;
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn version_line(binary: &Path) -> Option<String> {
    let output = Command::new(binary).arg("--version").output().ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let line = text.lines().next()?.trim();
    let lower = line.to_ascii_lowercase();
    if line.is_empty()
        || line.len() > 80
        || lower.contains("token")
        || lower.contains("bearer")
        || lower.contains("secret")
    {
        return None;
    }
    Some(line.to_string())
}

pub(in crate::acp) fn usable_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
}

/// Validate a selectable ACP config option value or mode identifier.
/// Permits bracketed model slugs up to 120 chars (such as
/// `composer-2.5[fast=true]` or `default[]`) while rejecting whitespace,
/// newlines, control characters, quotes, backslashes, and `--` flags.
pub(in crate::acp) fn config_option_value_ok(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && !value.starts_with("--")
        && value
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && byte != b'"' && byte != b'\\')
}

fn parse_config_option_choice(raw: &Value) -> Option<ConfigOptionChoiceDto> {
    let id = raw
        .get("value")
        .or_else(|| raw.get("id"))
        .or_else(|| raw.get("optionId"))
        .and_then(Value::as_str)
        .filter(|value| config_option_value_ok(value))?;
    let label = raw
        .get("name")
        .or_else(|| raw.get("label"))
        .and_then(Value::as_str)
        .unwrap_or(id);
    let description = raw
        .get("description")
        .and_then(Value::as_str)
        .map(|text| clip(text, 160))
        .filter(|text| !text.is_empty());
    Some(ConfigOptionChoiceDto {
        id: id.to_string(),
        label: clip(label, 80),
        description,
    })
}

fn parse_config_option_dto(raw: &Value) -> Option<ConfigOptionDto> {
    let id = raw
        .get("id")
        .or_else(|| raw.get("configId"))
        .and_then(Value::as_str)
        .filter(|value| usable_id(value))?;
    let label = raw
        .get("name")
        .or_else(|| raw.get("label"))
        .and_then(Value::as_str)
        .unwrap_or(id);
    let category = raw
        .get("category")
        .and_then(Value::as_str)
        .filter(|value| usable_id(value))
        .unwrap_or(id);
    let kind = raw
        .get("type")
        .and_then(Value::as_str)
        .filter(|value| usable_id(value))
        .unwrap_or("select");
    let current_value = raw
        .get("currentValue")
        .or_else(|| raw.get("value"))
        .and_then(Value::as_str)
        .filter(|value| config_option_value_ok(value))
        .map(str::to_string);
    let options = raw
        .get("options")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .take(64)
                .filter_map(parse_config_option_choice)
                .collect()
        })
        .unwrap_or_default();
    Some(ConfigOptionDto {
        id: id.to_string(),
        label: clip(label, 80),
        category: clip(category, 40),
        kind: clip(kind, 24),
        current_value,
        options,
    })
}

/// Harness-neutral parser for `session/new` `configOptions` (plus `modes`
/// synthesis when the server reports `modes` without an explicit `"mode"`
/// config option entry).
pub(in crate::acp) fn parse_session_config_options(created: &Value) -> Vec<ConfigOptionDto> {
    let mut parsed: Vec<ConfigOptionDto> = created
        .get("configOptions")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .take(16)
                .filter_map(parse_config_option_dto)
                .collect()
        })
        .unwrap_or_default();

    if !parsed.iter().any(|opt| opt.id == "mode") {
        if let Some(modes) = created.get("modes").and_then(Value::as_object) {
            let current_value = modes
                .get("currentModeId")
                .and_then(Value::as_str)
                .filter(|value| config_option_value_ok(value))
                .map(str::to_string);
            let options: Vec<ConfigOptionChoiceDto> = modes
                .get("availableModes")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .take(32)
                        .filter_map(parse_config_option_choice)
                        .collect()
                })
                .unwrap_or_default();
            if current_value.is_some() || !options.is_empty() {
                parsed.push(ConfigOptionDto {
                    id: "mode".into(),
                    label: "Mode".into(),
                    category: "mode".into(),
                    kind: "select".into(),
                    current_value,
                    options,
                });
            }
        }
    }

    parsed
}

/// Prior transcript held aside while `session/load` replays into an empty buffer.
/// A failed load puts it back. A successful load drops it.
struct TranscriptHold {
    messages: Vec<Message>,
    agent_bytes: usize,
    consumed_prompt_message_id: Option<String>,
    unconsumed_user_prompt: Option<String>,
}

/// Only an explicit replay-idle marker closes the window early. A historical
/// `state_update` of `idle` is part of a multi-turn replay and must not.
fn session_load_replay_went_idle(update: &Value) -> bool {
    update
        .pointer("/_meta/t3SessionLoadReady")
        .and_then(Value::as_str)
        == Some("replay_idle")
}

impl AcpRuntime {
    pub fn new() -> Arc<Self> {
        let harness = initial_kind();
        Arc::new(Self {
            shared: Shared {
                stdin: Mutex::new(None),
                pending: Mutex::new(HashMap::new()),
                threads: Mutex::new(Vec::new()),
                child: Mutex::new(None),
                stderr: Arc::new(Mutex::new(StderrRing::new())),
                next_id: Mutex::new(1),
                generation: Mutex::new(0),
                meta: Mutex::new(Meta {
                    model: initial_model_for_harness(&harness),
                    harness,
                    models: Vec::new(),
                    ready: false,
                    reason: None,
                    session_token: String::new(),
                    cwd: harness_cwd(),
                }),
                app: Mutex::new(None),
                permission_policy: Mutex::new(PermissionPolicy::default()),
                thread_grants: Mutex::new(ThreadGrantMap::default()),
                pending_permissions: Mutex::new(HashMap::new()),
                permission_timeout: Mutex::new(PERMISSION_PROMPT_TIMEOUT),
                k5_context_timeout: Mutex::new(K5_START_CONTEXT_TIMEOUT),
                grok_watchdog_timeout: Mutex::new(Duration::from_secs(
                    GROK_PERMISSION_WATCHDOG_SECS,
                )),
                grok_watchdogs: Mutex::new(HashMap::new()),
                next_watchdog_token: Mutex::new(1),
                #[cfg(test)]
                recorded_for_test: Mutex::new(Vec::new()),
                #[cfg(test)]
                emitted_for_test: Mutex::new(Vec::new()),
                #[cfg(test)]
                admission_endpoint_for_test: Mutex::new(None),
                #[cfg(test)]
                session_load_timeout: Mutex::new(Duration::from_secs(30)),
            },
        })
    }

    pub fn set_permission_policy(&self, policy: PermissionPolicy) {
        *self
            .shared
            .permission_policy
            .lock()
            .expect("acp permission_policy") = policy;
    }

    pub fn permission_policy(&self) -> PermissionPolicy {
        *self
            .shared
            .permission_policy
            .lock()
            .expect("acp permission_policy")
    }

    pub fn update_permission_policy(
        &self,
        auto_allow_workspace: bool,
        ask_pathless_commands: bool,
        ask_all_writes: Option<bool>,
    ) -> PermissionPolicy {
        let (prev, next) = {
            let mut policy = self
                .shared
                .permission_policy
                .lock()
                .expect("acp permission_policy");
            let prev = *policy;
            let next = PermissionPolicy {
                auto_allow_workspace,
                ask_pathless_commands,
                ask_all_writes: ask_all_writes.unwrap_or(prev.ask_all_writes),
            };
            *policy = next;
            (prev, next)
        };
        let (reason_code, decision, label) = policy_change_fact(prev, next);
        let (execution_id, harness) = {
            let threads = self.shared.threads.lock().expect("acp threads");
            if let Some(last) = threads.last() {
                (last.execution_id.clone(), last.harness.clone())
            } else {
                drop(threads);
                let meta = self.shared.meta.lock().expect("acp meta");
                ("acp.policy".to_string(), meta.harness.clone())
            }
        };
        self.record(
            &execution_id,
            "permission_policy_changed",
            json!({
                "label": label,
                "harness": harness,
                "decision": decision,
                "reasonCode": reason_code,
                "status": "active",
            }),
        );
        next
    }

    pub fn pending_permissions(&self, execution_id: Option<&str>) -> Vec<PendingPermissionDto> {
        let pending = self
            .shared
            .pending_permissions
            .lock()
            .expect("acp pending_permissions");
        let mut items: Vec<PendingPermissionDto> = pending
            .iter()
            .filter(|(_, entry)| execution_id.is_none_or(|id| entry.execution_id == id))
            .map(|(request_id, entry)| entry.to_dto(request_id))
            .collect();
        items.sort_by(|a, b| {
            a.execution_id
                .cmp(&b.execution_id)
                .then_with(|| a.request_id.cmp(&b.request_id))
        });
        items
    }

    pub fn respond_permission(
        &self,
        request_id: &str,
        option_id: &str,
        allow_in_thread: bool,
    ) -> AcpReply {
        if !usable_id(request_id) {
            return AcpReply::failure("unknown_request");
        }
        let (entry, resolution, should_grant_thread) = {
            let mut pending = self
                .shared
                .pending_permissions
                .lock()
                .expect("acp pending_permissions");
            let Some(entry_ref) = pending.get(request_id) else {
                return AcpReply::failure("unknown_request");
            };
            let (resolution, should_grant_thread) =
                match resolve_user_permission_choice(entry_ref, option_id, allow_in_thread) {
                    Ok(res) => res,
                    Err(reason) => return AcpReply::failure(reason),
                };
            let entry = pending
                .remove(request_id)
                .expect("checked pending permission entry");
            (entry, resolution, should_grant_thread)
        };
        if should_grant_thread {
            self.shared
                .thread_grants
                .lock()
                .expect("acp thread_grants")
                .grant(&entry.execution_id, entry.tool_kind, Instant::now());
        }
        let status = match &resolution {
            PermissionResolution::Resolved { decision, .. } => *decision,
            PermissionResolution::Aborted => "denied",
        };
        let execution_id = entry.execution_id.clone();
        let harness = entry.harness.clone();
        let _ = entry.sender.send(resolution);
        AcpReply::success(Some(execution_id), &harness, status)
    }

    pub fn bind_app(self: &Arc<Self>, app: AppHandle) {
        *self.shared.app.lock().expect("acp app") = Some(app);
    }

    pub fn set_grok_permission_watchdog_timeout(&self, timeout: Duration) {
        *self
            .shared
            .grok_watchdog_timeout
            .lock()
            .expect("acp grok_watchdog_timeout") = timeout;
    }

    pub fn status(self: &Arc<Self>) -> AcpReply {
        let kind = self.shared.meta.lock().expect("acp meta").harness.clone();
        let driver = match driver_named(&kind) {
            Ok(driver) => driver,
            Err(reason) => return AcpReply::failure(reason),
        };
        if resolve_binary(driver.binary_names()).is_none() {
            return AcpReply::failure("harness_missing");
        }
        {
            let meta = self.shared.meta.lock().expect("acp meta");
            if meta.ready {
                return AcpReply::success(None, driver.kind(), "ready");
            }
            if meta.reason.is_some() {
                return AcpReply::failure(meta.reason.as_deref().unwrap_or("not_running"));
            }
        }
        if let Err(reason) = self.ensure() {
            return AcpReply::failure(&reason);
        }
        AcpReply::success(None, driver.kind(), "ready")
    }

    pub fn threads(self: &Arc<Self>) -> Vec<ThreadSnapshot> {
        let threads = self.shared.threads.lock().expect("acp threads");
        threads
            .iter()
            .map(|thread| {
                let thinking_ms = if thread.thinking_active {
                    thread
                        .thinking_started_at
                        .map_or(thread.thinking_ms, |started| {
                            thread
                                .thinking_ms
                                .saturating_add(started.elapsed().as_millis() as u64)
                        })
                } else {
                    thread.thinking_ms
                };
                ThreadSnapshot {
                    execution_id: thread.execution_id.clone(),
                    title: thread.title.clone(),
                    status: thread.status.clone(),
                    harness: thread.harness.clone(),
                    messages: thread.messages.clone(),
                    tools: thread.tools.clone(),
                    plan: thread.plan.clone(),
                    files: thread.files.clone(),
                    usage: thread.usage.clone(),
                    opened_files: thread.opened_files.clone(),
                    edited_files: thread.edited_files.clone(),
                    base_sha: thread.base_sha.clone(),
                    head_sha: thread.head_sha.clone(),
                    thinking_active: thread.thinking_active,
                    thinking_ms,
                    config_options: thread.config_options.clone(),
                }
            })
            .collect()
    }

    pub fn open(self: &Arc<Self>, session: &str) -> AcpReply {
        if !usable_id(session) {
            return AcpReply::failure("invalid_input");
        }
        if let Err(reason) = self.ensure() {
            return AcpReply::failure(&reason);
        }
        let (status, body) = match LocalAdmissionAuthority::default().start_session(session) {
            Ok(reply) => reply,
            Err(_) => return AcpReply::failure("authority_unavailable"),
        };
        if !(200..300).contains(&status) {
            return AcpReply::failure("authority_unavailable");
        }
        let parsed: Value = match serde_json::from_str(&body) {
            Ok(value) => value,
            Err(_) => return AcpReply::failure("authority_unavailable"),
        };
        let execution_id = parsed
            .get("executionId")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_string();
        if !usable_id(&execution_id) {
            return AcpReply::failure("authority_unavailable");
        }
        let (cwd, model, harness) = {
            let meta = self.shared.meta.lock().expect("acp meta");
            (meta.cwd.clone(), meta.model.clone(), meta.harness.clone())
        };
        let created = match self.request(
            "session/new",
            json!({ "cwd": cwd, "mcpServers": [] }),
            Duration::from_secs(30),
        ) {
            Ok(value) => value,
            Err(reason) => return AcpReply::failure(&reason),
        };
        let acp_session_id = created
            .get("sessionId")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_string();
        if acp_session_id.is_empty() || acp_session_id.len() > 200 {
            return AcpReply::failure("harness_refused");
        }
        let Ok(driver) = driver_named(&harness) else {
            return AcpReply::failure("harness_unsupported");
        };
        let mut outcome = driver.post_create_session(
            &acp_session_id,
            &created,
            &model,
            &mut |method, params, timeout| self.request(method, params, timeout),
        );
        if outcome.config_options.is_empty() {
            outcome.config_options = parse_session_config_options(&created);
        }
        let uses_modes = created.get("modes").and_then(Value::as_object).is_some();
        let initial_config_options = outcome.config_options.clone();
        {
            let mut meta = self.shared.meta.lock().expect("acp meta");
            meta.session_token = session.to_string();
            if !outcome.advertised_models.is_empty() {
                meta.models = outcome.advertised_models;
            }
            if outcome.clear_selected_model {
                meta.model.clear();
            }
            let mut threads = self.shared.threads.lock().expect("acp threads");
            threads.push(Thread {
                execution_id: execution_id.clone(),
                acp_session_id,
                harness: harness.clone(),
                title: "New thread".into(),
                status: "waiting".into(),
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
                config_options: outcome.config_options,
                uses_modes,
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
        }
        self.record(
            &execution_id,
            "session_started",
            json!({
                "label": "Session started",
                "status": "running",
                "harness": harness,
            }),
        );
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": "waiting",
        }));
        if !initial_config_options.is_empty() {
            self.emit_config_options(&execution_id, &initial_config_options, "waiting");
        }
        AcpReply::success(Some(execution_id), &harness, "waiting")
    }

    pub fn prompt(self: &Arc<Self>, execution_id: &str, text: &str) -> AcpReply {
        if !usable_id(execution_id) || text.trim().is_empty() || text.len() > PROMPT_LIMIT {
            return AcpReply::failure("invalid_input");
        }
        let user_text = text.trim();
        let (acp_session_id, thread_harness, is_first_prompt) = {
            let mut threads = self.shared.threads.lock().expect("acp threads");
            let Some(thread) = threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            else {
                return AcpReply::failure("unknown_thread");
            };
            if thread.status == "running" || thread.loading_session {
                return AcpReply::failure("busy");
            }
            let first = !thread.first_prompt_dispatched;
            thread.first_prompt_dispatched = true;
            thread.status = "running".into();
            thread.pending_stop_reason = None;
            thread.watchdog_tripped = false;
            thread.unconsumed_user_prompt = Some(user_text.to_string());
            thread.consumed_prompt_message_id = None;
            let title = user_text.chars().take(48).collect::<String>();
            if thread.title == "New thread" {
                thread.title = title;
            }
            push_message(&mut thread.messages, "user", user_text);
            (thread.acp_session_id.clone(), thread.harness.clone(), first)
        };
        self.emit(json!({
            "executionId": execution_id,
            "kind": "message",
            "role": "user",
            "text": user_text,
            "status": "running",
        }));
        let mut prompt_blocks = Vec::with_capacity(2);
        if is_first_prompt {
            let session_token = self
                .shared
                .meta
                .lock()
                .expect("acp meta")
                .session_token
                .clone();
            let timeout = *self
                .shared
                .k5_context_timeout
                .lock()
                .expect("acp k5_context_timeout");
            let authority = self.k5_authority();
            let attachment =
                fetch_first_prompt_k5_context(&authority, execution_id, &session_token, timeout);
            {
                let mut threads = self.shared.threads.lock().expect("acp threads");
                if let Some(thread) = threads
                    .iter_mut()
                    .find(|thread| thread.execution_id == execution_id)
                {
                    thread.k5_attached = attachment.k5_attached;
                    thread.k5_capsule_id = attachment.capsule_id.clone();
                }
            }
            self.emit(attachment.status_dto(execution_id).emit_payload());
            if let Some(k5_block) = attachment.context_block {
                prompt_blocks.push(json!({ "type": "text", "text": k5_block }));
            }
        }
        prompt_blocks.push(json!({ "type": "text", "text": user_text }));
        let result = self.request_for_thread(
            execution_id,
            "session/prompt",
            json!({
                "sessionId": acp_session_id,
                "prompt": prompt_blocks,
            }),
            Duration::from_secs(600),
        );
        self.disarm_grok_watchdog(execution_id);
        let (pending_stop, already_tripped) = {
            let mut threads = self.shared.threads.lock().expect("acp threads");
            if let Some(thread) = threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            {
                (thread.pending_stop_reason.take(), thread.watchdog_tripped)
            } else {
                (None, false)
            }
        };
        if already_tripped
            || matches!(&result, Err(reason) if reason == "grok_not_honoring_permissions")
        {
            let mut threads = self.shared.threads.lock().expect("acp threads");
            if let Some(thread) = threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            {
                thread.status = "interrupted".into();
            }
            return AcpReply::failure("grok_not_honoring_permissions");
        }
        let (status, outcome, activity) = match &result {
            Ok(value) => {
                let stop = value
                    .get("stopReason")
                    .and_then(|item| item.as_str())
                    .or(pending_stop.as_deref())
                    .unwrap_or("end_turn");
                if stop == "cancelled" {
                    ("interrupted", "cancelled", "turn_cancelled")
                } else {
                    ("waiting", "succeeded", "turn_completed")
                }
            }
            Err(_) => ("done", "failed", "turn_completed"),
        };
        let bytes = {
            let mut threads = self.shared.threads.lock().expect("acp threads");
            if let Some(thread) = threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            {
                thread.status = status.into();
                if thread.thinking_active {
                    if let Some(started) = thread.thinking_started_at.take() {
                        thread.thinking_ms = thread
                            .thinking_ms
                            .saturating_add(started.elapsed().as_millis() as u64);
                    }
                    thread.thinking_active = false;
                }
                thread.agent_bytes
            } else {
                0
            }
        };
        self.record(
            execution_id,
            activity,
            json!({
                "label": if activity == "turn_cancelled" { "Turn cancelled" } else { "Agent reply" },
                "status": if status == "waiting" { "completed" } else { status },
                "outcome": outcome,
                "byteCount": bytes,
                "harness": thread_harness,
            }),
        );
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": status,
        }));
        match result {
            Ok(_) => AcpReply::success(Some(execution_id.to_string()), &thread_harness, status),
            Err(reason) => AcpReply::failure(&reason),
        }
    }

    pub fn interrupt(self: &Arc<Self>, execution_id: &str) -> AcpReply {
        let (acp_session_id, thread_harness) = {
            let threads = self.shared.threads.lock().expect("acp threads");
            match threads
                .iter()
                .find(|thread| thread.execution_id == execution_id)
            {
                Some(thread) => (thread.acp_session_id.clone(), thread.harness.clone()),
                None => return AcpReply::failure("unknown_thread"),
            }
        };
        self.disarm_grok_watchdog(execution_id);
        self.clear_thread_grants_and_pending(execution_id);
        if self
            .notify("session/cancel", json!({ "sessionId": acp_session_id }))
            .is_err()
        {
            return AcpReply::failure("not_running");
        }
        {
            let mut threads = self.shared.threads.lock().expect("acp threads");
            if let Some(thread) = threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            {
                thread.status = "interrupted".into();
                if thread.thinking_active {
                    if let Some(started) = thread.thinking_started_at.take() {
                        thread.thinking_ms = thread
                            .thinking_ms
                            .saturating_add(started.elapsed().as_millis() as u64);
                    }
                    thread.thinking_active = false;
                }
            }
        }
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": "interrupted",
        }));
        AcpReply::success(
            Some(execution_id.to_string()),
            &thread_harness,
            "interrupted",
        )
    }

    fn session_load_timeout(&self) -> Duration {
        #[cfg(test)]
        {
            *self
                .shared
                .session_load_timeout
                .lock()
                .expect("acp load timeout")
        }
        #[cfg(not(test))]
        {
            Duration::from_secs(30)
        }
    }

    fn finish_session_load(&self, execution_id: &str, succeeded: bool, prior: TranscriptHold) {
        let mut threads = self.shared.threads.lock().expect("acp threads");
        let Some(thread) = threads
            .iter_mut()
            .find(|thread| thread.execution_id == execution_id)
        else {
            return;
        };
        thread.loading_session = false;
        if succeeded {
            thread.status = "waiting".into();
            return;
        }
        thread.messages = prior.messages;
        thread.agent_bytes = prior.agent_bytes;
        thread.consumed_prompt_message_id = prior.consumed_prompt_message_id;
        thread.unconsumed_user_prompt = prior.unconsumed_user_prompt;
    }

    pub fn resume(self: &Arc<Self>, execution_id: &str) -> AcpReply {
        if let Err(reason) = self.ensure() {
            return AcpReply::failure(&reason);
        }
        let (acp_session_id, thread_harness, prior) = {
            let mut threads = self.shared.threads.lock().expect("acp threads");
            let Some(thread) = threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            else {
                return AcpReply::failure("unknown_thread");
            };
            if thread.status == "running" || thread.loading_session {
                return AcpReply::failure("busy");
            }
            thread.loading_session = true;
            let prior = TranscriptHold {
                messages: std::mem::take(&mut thread.messages),
                agent_bytes: std::mem::replace(&mut thread.agent_bytes, 0),
                consumed_prompt_message_id: thread.consumed_prompt_message_id.take(),
                unconsumed_user_prompt: thread.unconsumed_user_prompt.take(),
            };
            (
                thread.acp_session_id.clone(),
                thread.harness.clone(),
                prior,
            )
        };
        let cwd = self.shared.meta.lock().expect("acp meta").cwd.clone();
        self.disarm_grok_watchdog(execution_id);
        self.shared
            .thread_grants
            .lock()
            .expect("acp thread_grants")
            .clear_execution(execution_id);
        let loaded = self.request(
            "session/load",
            json!({ "sessionId": acp_session_id, "cwd": cwd, "mcpServers": [] }),
            self.session_load_timeout(),
        );
        let succeeded = loaded.is_ok();
        self.finish_session_load(execution_id, succeeded, prior);
        if !succeeded {
            return AcpReply::failure("resume_unavailable");
        }
        self.record(
            execution_id,
            "session_resumed",
            json!({ "label": "Session resumed", "status": "waiting", "harness": thread_harness.clone() }),
        );
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": "waiting",
        }));
        AcpReply::success(Some(execution_id.to_string()), &thread_harness, "waiting")
    }

    fn ensure(self: &Arc<Self>) -> Result<(), String> {
        let kind = self.shared.meta.lock().expect("acp meta").harness.clone();
        let driver = driver_named(&kind).map_err(|reason| reason.to_string())?;
        {
            let meta = self.shared.meta.lock().expect("acp meta");
            if meta.ready {
                return Ok(());
            }
        }
        let binary =
            resolve_binary(driver.binary_names()).ok_or_else(|| "harness_missing".to_string())?;
        self.stop_child(Duration::from_secs(1));
        let cwd = harness_cwd();
        let mut command = Command::new(&binary);
        command
            .args(driver.spawn_args())
            .current_dir(&cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command.spawn().map_err(|_| "harness_missing".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "harness_missing".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "harness_missing".to_string())?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "harness_missing".to_string())?;
        if let Ok(mut ring) = self.shared.stderr.lock() {
            ring.clear();
        }
        let stderr_ring = Arc::clone(&self.shared.stderr);
        let tap = StderrTap {
            inner: stderr,
            runtime: Arc::downgrade(self),
            tail: String::new(),
        };
        std::thread::spawn(move || pump_stderr(tap, stderr_ring));
        *self.shared.stdin.lock().expect("acp stdin") = Some(stdin);
        *self.shared.child.lock().expect("acp child") = Some(child);
        {
            let mut meta = self.shared.meta.lock().expect("acp meta");
            meta.harness = driver.kind().to_string();
            meta.cwd = cwd;
            meta.reason = None;
        }
        let generation = {
            let mut generation = self.shared.generation.lock().expect("acp generation");
            *generation = generation.saturating_add(1);
            *generation
        };
        let reader_runtime = Arc::clone(self);
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let Ok(line) = line else { break };
                reader_runtime.on_line(&line);
            }
            if *reader_runtime.shared.generation.lock().expect("acp generation") != generation {
                return;
            }
            let mut meta = reader_runtime.shared.meta.lock().expect("acp meta");
            meta.ready = false;
            meta.reason = Some("harness_exited".into());
        });
        let init = self.request(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": {},
                "clientInfo": { "name": "nous-desktop", "version": "0.1.0" },
            }),
            Duration::from_secs(20),
        )?;
        let methods = init
            .get("authMethods")
            .and_then(|value| value.as_array())
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.get("id").and_then(|id| id.as_str()).map(str::to_string))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let api_key_present = driver
            .api_key_env()
            .and_then(|name| std::env::var(name).ok())
            .is_some_and(|value| !value.trim().is_empty());
        match driver.choose_auth(&methods, api_key_present) {
            AuthChoice::Use(method_id) => {
                if self
                    .request(
                        "authenticate",
                        json!({ "methodId": method_id }),
                        Duration::from_secs(20),
                    )
                    .is_err()
                {
                    self.fail("auth_required");
                    return Err("auth_required".into());
                }
            }
            AuthChoice::Skip => {}
            AuthChoice::Required => {
                self.fail("auth_required");
                return Err("auth_required".into());
            }
        }
        self.shared.meta.lock().expect("acp meta").ready = true;
        Ok(())
    }

    pub fn catalog(self: &Arc<Self>) -> Vec<HarnessCard> {
        let (active, ready, reason) = {
            let meta = self.shared.meta.lock().expect("acp meta");
            (meta.harness.clone(), meta.ready, meta.reason.clone())
        };
        ALL_HARNESSES
            .iter()
            .map(|driver| {
                let kind = driver.kind();
                let binary = resolve_binary(driver.binary_names());
                let signed_in = if active == kind {
                    if ready {
                        Some(true)
                    } else if reason.as_deref() == Some("auth_required") {
                        Some(false)
                    } else {
                        None
                    }
                } else {
                    binary.as_deref().and_then(|path| driver.check_signed_in(path))
                };
                HarnessCard {
                    kind: kind.to_string(),
                    label: driver.label().to_string(),
                    installed: binary.is_some(),
                    version: binary
                        .as_ref()
                        .and_then(|path| version_line(path))
                        .unwrap_or_default(),
                    signed_in,
                    auth_hint: driver.auth_hint().to_string(),
                }
            })
            .collect()
    }

    pub fn select(self: &Arc<Self>, kind: &str) -> AcpReply {
        if driver_named(kind).is_err() {
            return AcpReply::failure("harness_unsupported");
        }
        let running = self
            .shared
            .threads
            .lock()
            .expect("acp threads")
            .iter()
            .any(|thread| thread.status == "running");
        if running {
            return AcpReply::failure("thread_running");
        }
        self.stop_child(Duration::from_secs(2));
        let mut meta = self.shared.meta.lock().expect("acp meta");
        meta.harness = kind.to_string();
        meta.model = initial_model_for_harness(kind);
        meta.models.clear();
        meta.ready = false;
        meta.reason = None;
        AcpReply::success(None, kind, "selected")
    }

    pub fn model_state(&self) -> ModelState {
        let meta = self.shared.meta.lock().expect("acp meta");
        let mut options = vec![ModelChoice {
            id: "default".into(),
            label: "Provider default".into(),
        }];
        for choice in &meta.models {
            if !options.iter().any(|item| item.id == choice.id) {
                options.push(choice.clone());
            }
        }
        if !meta.model.is_empty() && !options.iter().any(|item| item.id == meta.model) {
            options.push(ModelChoice {
                id: meta.model.clone(),
                label: meta.model.clone(),
            });
        }
        ModelState {
            current: if meta.model.is_empty() {
                "default".into()
            } else {
                meta.model.clone()
            },
            options,
        }
    }

    pub fn set_model(self: &Arc<Self>, model: &str) -> AcpReply {
        let chosen = if model == "default" {
            String::new()
        } else {
            model.to_string()
        };
        let advertised = self.shared.meta.lock().expect("acp meta").models.clone();
        if !harnesses::cursor::accept_model(&chosen, &advertised) {
            return AcpReply::failure("model_rejected");
        }
        let session_id = self
            .shared
            .threads
            .lock()
            .expect("acp threads")
            .last()
            .map(|thread| thread.acp_session_id.clone())
            .filter(|id| !id.is_empty());
        if !chosen.is_empty() {
            if let Some(session_id) = session_id {
                if self
                    .request(
                        "session/set_config_option",
                        json!({
                            "sessionId": session_id,
                            "configId": "model",
                            "value": chosen,
                        }),
                        Duration::from_secs(15),
                    )
                    .is_err()
                {
                    return AcpReply::failure("model_rejected");
                }
            }
        }
        let harness = {
            let mut meta = self.shared.meta.lock().expect("acp meta");
            meta.model = chosen;
            meta.harness.clone()
        };
        AcpReply::success(None, &harness, "model")
    }

    /// Dynamically switch a harness-advertised session config option or mode.
    ///
    /// Uses `session/set_mode` when `config_id == "mode"` and the open session
    /// advertised ACP `modes`, otherwise `session/set_config_option`.
    pub fn set_option(
        self: &Arc<Self>,
        execution_id: &str,
        config_id: &str,
        value: &str,
    ) -> AcpReply {
        if !usable_id(execution_id) || !usable_id(config_id) || !config_option_value_ok(value) {
            return AcpReply::failure("invalid_input");
        }
        let (acp_session_id, uses_modes, thread_harness) = {
            let threads = self.shared.threads.lock().expect("acp threads");
            let Some(thread) = threads
                .iter()
                .find(|thread| thread.execution_id == execution_id)
            else {
                return AcpReply::failure("unknown_thread");
            };
            if !thread.config_options.is_empty() {
                let Some(option) = thread.config_options.iter().find(|opt| opt.id == config_id)
                else {
                    return AcpReply::failure("model_rejected");
                };
                if !option.options.is_empty()
                    && !option.options.iter().any(|choice| choice.id == value)
                {
                    return AcpReply::failure("model_rejected");
                }
            }
            (
                thread.acp_session_id.clone(),
                thread.uses_modes,
                thread.harness.clone(),
            )
        };
        let rpc_result = if config_id == "mode" && uses_modes {
            self.request(
                "session/set_mode",
                json!({
                    "sessionId": acp_session_id,
                    "modeId": value,
                }),
                Duration::from_secs(15),
            )
        } else {
            self.request(
                "session/set_config_option",
                json!({
                    "sessionId": acp_session_id,
                    "configId": config_id,
                    "value": value,
                }),
                Duration::from_secs(15),
            )
        };
        let Ok(rpc_value) = rpc_result else {
            return AcpReply::failure("model_rejected");
        };
        if config_id == "model" {
            self.shared.meta.lock().expect("acp meta").model = value.to_string();
        }
        let (updated_options, thread_status) = {
            let mut threads = self.shared.threads.lock().expect("acp threads");
            if let Some(thread) = threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            {
                if let Some(arr) = rpc_value.get("configOptions").and_then(Value::as_array) {
                    let parsed: Vec<ConfigOptionDto> = arr
                        .iter()
                        .take(16)
                        .filter_map(parse_config_option_dto)
                        .collect();
                    if !parsed.is_empty() {
                        thread.config_options = parsed;
                    }
                }
                for opt in &mut thread.config_options {
                    if opt.id == config_id {
                        opt.current_value = Some(value.to_string());
                    }
                }
                (thread.config_options.clone(), thread.status.clone())
            } else {
                (Vec::new(), "waiting".to_string())
            }
        };
        self.emit_config_options(execution_id, &updated_options, &thread_status);
        AcpReply::success(Some(execution_id.to_string()), &thread_harness, &thread_status)
    }

    pub fn context_status(&self, execution_id: Option<&str>) -> ContextStatusDto {
        let threads = self.shared.threads.lock().expect("acp threads");
        let target = match execution_id {
            Some(id) => threads.iter().find(|thread| thread.execution_id == id),
            None => threads.last(),
        };
        match target {
            Some(thread) => ContextStatusDto {
                execution_id: thread.execution_id.clone(),
                k5_attached: thread.k5_attached,
                capsule_id: if thread.k5_attached {
                    thread.k5_capsule_id.clone()
                } else {
                    None
                },
            },
            None => ContextStatusDto::absent(execution_id.unwrap_or("")),
        }
    }

    fn emit_config_options(
        &self,
        execution_id: &str,
        config_options: &[ConfigOptionDto],
        status: &str,
    ) {
        self.emit(json!({
            "executionId": execution_id,
            "kind": "config_options",
            "configOptions": config_options,
            "status": status,
        }));
    }

    fn k5_authority(&self) -> LocalAdmissionAuthority {
        #[cfg(test)]
        {
            let override_path = self
                .shared
                .admission_endpoint_for_test
                .lock()
                .expect("acp admission_endpoint_for_test")
                .clone();
            LocalAdmissionAuthority::with_path(override_path)
        }
        #[cfg(not(test))]
        {
            LocalAdmissionAuthority::default()
        }
    }

    pub fn shutdown(&self, deadline: Duration) -> bool {
        {
            let mut meta = self.shared.meta.lock().expect("acp meta");
            meta.ready = false;
            meta.reason = None;
        }
        !matches!(self.stop_child(deadline), ReapOutcome::TimedOut)
    }

    pub fn stderr_excerpt(&self) -> String {
        self.shared
            .stderr
            .lock()
            .map(|ring| ring.to_sanitized_string())
            .unwrap_or_default()
    }

    fn stop_child(&self, deadline: Duration) -> ReapOutcome {
        {
            let mut generation = self.shared.generation.lock().expect("acp generation");
            *generation = generation.saturating_add(1);
        }
        *self.shared.stdin.lock().expect("acp stdin") = None;
        self.shared.pending.lock().expect("acp pending").clear();
        self.shared
            .grok_watchdogs
            .lock()
            .expect("acp grok_watchdogs")
            .clear();
        self.shared
            .thread_grants
            .lock()
            .expect("acp thread_grants")
            .clear_all();
        let aborted_entries: Vec<PendingPermissionEntry> = self
            .shared
            .pending_permissions
            .lock()
            .expect("acp pending_permissions")
            .drain()
            .map(|(_, entry)| entry)
            .collect();
        for entry in aborted_entries {
            let _ = entry.sender.send(PermissionResolution::Aborted);
        }
        let mut child = self.shared.child.lock().expect("acp child").take();
        reap_child(&mut child, deadline)
    }

    fn clear_thread_grants_and_pending(&self, execution_id: &str) {
        self.shared
            .thread_grants
            .lock()
            .expect("acp thread_grants")
            .clear_execution(execution_id);
        let aborted: Vec<PendingPermissionEntry> = {
            let mut pending = self
                .shared
                .pending_permissions
                .lock()
                .expect("acp pending_permissions");
            let keys: Vec<String> = pending
                .iter()
                .filter(|(_, entry)| entry.execution_id == execution_id)
                .map(|(k, _)| k.clone())
                .collect();
            keys.into_iter()
                .filter_map(|key| pending.remove(&key))
                .collect()
        };
        for entry in aborted {
            let _ = entry.sender.send(PermissionResolution::Aborted);
        }
    }

    pub(in crate::acp) fn handle_permission_request(
        self: &Arc<Self>,
        id: Value,
        params: &Value,
    ) {
        let session_id = params
            .get("sessionId")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let title = clip(
            params
                .pointer("/toolCall/title")
                .or_else(|| params.get("title"))
                .and_then(|value| value.as_str())
                .unwrap_or("Permission"),
            80,
        );
        let thread_info = {
            let threads = self.shared.threads.lock().expect("acp threads");
            threads
                .iter()
                .find(|thread| thread.acp_session_id == session_id)
                .map(|thread| (thread.execution_id.clone(), thread.harness.clone()))
        };
        let Some((execution_id, thread_harness)) = thread_info else {
            let _ = self.write_line(
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "outcome": { "outcome": "cancelled" } }
                })
                .to_string(),
            );
            return;
        };
        self.disarm_grok_watchdog(&execution_id);

        let cwd = self.shared.meta.lock().expect("acp meta").cwd.clone();
        let policy = *self
            .shared
            .permission_policy
            .lock()
            .expect("acp permission_policy");
        let outcome = {
            let mut grants = self
                .shared
                .thread_grants
                .lock()
                .expect("acp thread_grants");
            evaluate_permission(
                params,
                &cwd,
                &policy,
                &mut grants,
                &execution_id,
                Instant::now(),
            )
        };

        if outcome.expired_thread_grant {
            self.record_permission_decided(
                &execution_id,
                &thread_harness,
                "denied",
                "thread_allow_expired",
                outcome.tool_kind,
                "cancelled",
            );
        }

        match outcome.evaluation {
            PermissionEvaluation::Allowed {
                reason_code,
                outcome_json,
            } => {
                let _ = self.write_line(
                    &json!({ "jsonrpc": "2.0", "id": id, "result": outcome_json }).to_string(),
                );
                self.emit_permission_outcome(&execution_id, &title, "allowed", "completed");
                self.record_permission_decided(
                    &execution_id,
                    &thread_harness,
                    "allowed",
                    reason_code,
                    outcome.tool_kind,
                    "completed",
                );
            }
            PermissionEvaluation::Denied {
                reason_code,
                outcome_json,
            } => {
                let _ = self.write_line(
                    &json!({ "jsonrpc": "2.0", "id": id, "result": outcome_json }).to_string(),
                );
                self.emit_permission_outcome(&execution_id, &title, "denied", "cancelled");
                self.record_permission_decided(
                    &execution_id,
                    &thread_harness,
                    "denied",
                    reason_code,
                    outcome.tool_kind,
                    "cancelled",
                );
            }
            PermissionEvaluation::AskUser {
                reason_code,
                category,
                target,
                allow_thread_option,
                options_from_harness,
                options,
            } => {
                let request_id = uuid::Uuid::new_v4().simple().to_string();
                let (tx, rx) = mpsc::channel();
                let captured_gen = *self.shared.generation.lock().expect("acp generation");
                let timeout = *self.shared.permission_timeout.lock().expect("acp timeout");
                let emit_options = options.clone();
                self.shared
                    .pending_permissions
                    .lock()
                    .expect("acp pending_permissions")
                    .insert(
                        request_id.clone(),
                        PendingPermissionEntry {
                            execution_id: execution_id.clone(),
                            harness: thread_harness.clone(),
                            tool_kind: outcome.tool_kind,
                            category,
                            title: title.clone(),
                            target: target.clone(),
                            reason_code,
                            allow_thread_option,
                            options_from_harness,
                            options,
                            sender: tx,
                        },
                    );
                self.emit(json!({
                    "executionId": execution_id,
                    "kind": "permission_pending",
                    "requestId": request_id,
                    "title": title,
                    "category": category,
                    "target": target,
                    "options": emit_options,
                }));
                let runtime = Arc::clone(self);
                let tool_kind = outcome.tool_kind;
                std::thread::spawn(move || {
                    runtime.wait_for_permission_reply(
                        id,
                        request_id,
                        execution_id,
                        thread_harness,
                        tool_kind,
                        title,
                        captured_gen,
                        timeout,
                        rx,
                    );
                });
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn wait_for_permission_reply(
        &self,
        id: Value,
        request_id: String,
        execution_id: String,
        harness: String,
        tool_kind: &'static str,
        title: String,
        captured_gen: u64,
        timeout: Duration,
        rx: Receiver<PermissionResolution>,
    ) {
        let resolved = match rx.recv_timeout(timeout) {
            Ok(res) => Some(res),
            Err(RecvTimeoutError::Timeout) => {
                let removed = self
                    .shared
                    .pending_permissions
                    .lock()
                    .expect("acp pending_permissions")
                    .remove(&request_id);
                if removed.is_some() {
                    Some(PermissionResolution::Resolved {
                        outcome_json: json!({ "outcome": { "outcome": "cancelled" } }),
                        decision: "denied",
                        reason_code: "permission_timeout",
                    })
                } else {
                    rx.try_recv().ok()
                }
            }
            Err(RecvTimeoutError::Disconnected) => None,
        };
        let Some(resolution) = resolved else {
            return;
        };
        if *self.shared.generation.lock().expect("acp generation") != captured_gen {
            return;
        }
        match resolution {
            PermissionResolution::Resolved {
                outcome_json,
                decision,
                reason_code,
            } => {
                let status = if decision == "allowed" {
                    "completed"
                } else {
                    "cancelled"
                };
                let _ = self.write_line(
                    &json!({ "jsonrpc": "2.0", "id": id, "result": outcome_json }).to_string(),
                );
                self.emit_permission_outcome(&execution_id, &title, decision, status);
                self.record_permission_decided(
                    &execution_id,
                    &harness,
                    decision,
                    reason_code,
                    tool_kind,
                    status,
                );
            }
            PermissionResolution::Aborted => {
                let _ = self.write_line(
                    &json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "outcome": { "outcome": "cancelled" } }
                    })
                    .to_string(),
                );
                self.emit_permission_outcome(&execution_id, &title, "denied", "cancelled");
                self.record_permission_decided(
                    &execution_id,
                    &harness,
                    "denied",
                    "user_denied",
                    tool_kind,
                    "cancelled",
                );
            }
        }
    }

    fn emit_permission_outcome(
        &self,
        execution_id: &str,
        title: &str,
        decision: &str,
        status: &str,
    ) {
        self.emit(json!({
            "executionId": execution_id,
            "kind": "permission",
            "title": clip(title, 80),
            "decision": decision,
            "status": status,
        }));
    }

    fn record_permission_decided(
        &self,
        execution_id: &str,
        harness: &str,
        decision: &str,
        reason_code: &str,
        tool_kind: &str,
        status: &str,
    ) {
        self.record(
            execution_id,
            "permission_decided",
            json!({
                "label": "Permission decided",
                "harness": harness,
                "decision": decision,
                "reasonCode": reason_code,
                "toolKind": tool_kind,
                "status": status,
            }),
        );
    }

    fn fail(&self, reason: &str) {
        {
            let mut meta = self.shared.meta.lock().expect("acp meta");
            meta.ready = false;
            meta.reason = Some(reason.to_string());
        }
        self.stop_child(Duration::from_secs(2));
    }

    pub(in crate::acp) fn check_stderr_hint(self: &Arc<Self>, excerpt_lower: &str) {
        if !stderr_indicates_interactive_prompt(excerpt_lower) {
            return;
        }
        let target = {
            let threads = self.shared.threads.lock().expect("acp threads");
            threads
                .iter()
                .rev()
                .find(|thread| thread.harness == "grok-build" && thread.status == "running")
                .map(|thread| (thread.execution_id.clone(), thread.acp_session_id.clone()))
        };
        if let Some((execution_id, acp_session_id)) = target {
            self.arm_grok_watchdog(&execution_id, &acp_session_id);
        }
    }

    fn arm_grok_watchdog(self: &Arc<Self>, execution_id: &str, acp_session_id: &str) {
        let token = {
            let mut next = self
                .shared
                .next_watchdog_token
                .lock()
                .expect("acp next_watchdog_token");
            let mut watchdogs = self
                .shared
                .grok_watchdogs
                .lock()
                .expect("acp grok_watchdogs");
            if let Some(existing) = watchdogs.get_mut(execution_id) {
                existing.last_activity_at = Instant::now();
                return;
            }
            let token = *next;
            *next = next.saturating_add(1);
            watchdogs.insert(
                execution_id.to_string(),
                GrokWatchdogState {
                    armed_token: token,
                    last_activity_at: Instant::now(),
                },
            );
            token
        };
        let captured_gen = *self.shared.generation.lock().expect("acp generation");
        let timeout = *self
            .shared
            .grok_watchdog_timeout
            .lock()
            .expect("acp grok_watchdog_timeout");
        let exec_id = execution_id.to_string();
        let acp_sid = acp_session_id.to_string();
        let runtime = Arc::clone(self);
        std::thread::spawn(move || {
            loop {
                let sleep_for = {
                    if *runtime.shared.generation.lock().expect("acp generation") != captured_gen {
                        return;
                    }
                    let mut watchdogs = runtime
                        .shared
                        .grok_watchdogs
                        .lock()
                        .expect("acp grok_watchdogs");
                    let Some(entry) = watchdogs.get(&exec_id) else {
                        return;
                    };
                    if entry.armed_token != token {
                        return;
                    }
                    let elapsed = Instant::now().saturating_duration_since(entry.last_activity_at);
                    if elapsed >= timeout {
                        watchdogs.remove(&exec_id);
                        drop(watchdogs);
                        runtime.fire_grok_permission_watchdog(&exec_id, &acp_sid, captured_gen);
                        return;
                    }
                    (timeout - elapsed).min(Duration::from_millis(250))
                };
                std::thread::sleep(sleep_for);
            }
        });
    }

    fn touch_grok_watchdog(&self, execution_id: &str) {
        let mut watchdogs = self
            .shared
            .grok_watchdogs
            .lock()
            .expect("acp grok_watchdogs");
        if let Some(entry) = watchdogs.get_mut(execution_id) {
            entry.last_activity_at = Instant::now();
        }
    }

    fn disarm_grok_watchdog(&self, execution_id: &str) {
        self.shared
            .grok_watchdogs
            .lock()
            .expect("acp grok_watchdogs")
            .remove(execution_id);
    }

    fn fire_grok_permission_watchdog(
        &self,
        execution_id: &str,
        acp_session_id: &str,
        captured_gen: u64,
    ) {
        if *self.shared.generation.lock().expect("acp generation") != captured_gen {
            return;
        }
        let has_pending_permission = self
            .shared
            .pending_permissions
            .lock()
            .expect("acp pending_permissions")
            .values()
            .any(|entry| entry.execution_id == execution_id);
        if has_pending_permission {
            return;
        }
        let rpc_id = {
            let mut threads = self.shared.threads.lock().expect("acp threads");
            let Some(thread) = threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            else {
                return;
            };
            if thread.harness != "grok-build" || thread.watchdog_tripped {
                return;
            }
            if thread.thinking_active {
                if let Some(started) = thread.thinking_started_at.take() {
                    thread.thinking_ms = thread
                        .thinking_ms
                        .saturating_add(started.elapsed().as_millis() as u64);
                }
                thread.thinking_active = false;
            }
            thread.status = "interrupted".into();
            thread.watchdog_tripped = true;
            thread.active_prompt_rpc_id.take()
        };
        if let Some(id) = rpc_id {
            if let Some(sender) = self
                .shared
                .pending
                .lock()
                .expect("acp pending")
                .remove(&id)
            {
                let _ = sender.send(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32000, "message": "grok_not_honoring_permissions" }
                }));
            }
        }
        let _ = self.notify("session/cancel", json!({ "sessionId": acp_session_id }));
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": "interrupted",
            "text": "grok_not_honoring_permissions",
        }));
        self.record(
            execution_id,
            "turn_cancelled",
            json!({
                "label": "Turn cancelled",
                "status": "cancelled",
                "outcome": "blocked",
                "reasonCode": "grok_not_honoring_permissions",
                "harness": "grok-build",
            }),
        );
    }

    pub(in crate::acp) fn handle_xai_prompt_complete(&self, params: &Value) {
        let session_id = params
            .get("sessionId")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let stop_reason = params
            .get("stopReason")
            .and_then(|value| value.as_str())
            .unwrap_or("end_turn")
            .trim()
            .to_ascii_lowercase();
        let (execution_id, status_to_emit) = {
            let mut threads = self.shared.threads.lock().expect("acp threads");
            let Some(thread) = threads
                .iter_mut()
                .find(|thread| thread.acp_session_id == session_id)
            else {
                return;
            };
            thread.pending_stop_reason = Some(stop_reason.clone());
            thread.unconsumed_user_prompt = None;
            if thread.thinking_active {
                if let Some(started) = thread.thinking_started_at.take() {
                    thread.thinking_ms = thread
                        .thinking_ms
                        .saturating_add(started.elapsed().as_millis() as u64);
                }
                thread.thinking_active = false;
            }
            if !thread.watchdog_tripped {
                thread.status = if stop_reason == "cancelled" {
                    "interrupted".into()
                } else if thread.status == "idle" {
                    "idle".into()
                } else {
                    "waiting".into()
                };
            }
            (thread.execution_id.clone(), thread.status.clone())
        };
        self.disarm_grok_watchdog(&execution_id);
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": status_to_emit,
        }));
    }

    pub(in crate::acp) fn handle_xai_queue_changed(&self, params: &Value) {
        let session_id = params
            .get("sessionId")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let queued_count = params
            .get("queuedCount")
            .or_else(|| params.get("count"))
            .or_else(|| params.get("length"))
            .and_then(|value| value.as_u64())
            .map(|n| (n as usize).min(64))
            .or_else(|| {
                params
                    .get("queue")
                    .or_else(|| params.get("entries"))
                    .or_else(|| params.get("items"))
                    .or_else(|| params.get("queuedPrompts"))
                    .and_then(|value| value.as_array())
                    .map(|items| items.len().min(64))
            })
            .unwrap_or(0);
        let (execution_id, status) = {
            let mut threads = self.shared.threads.lock().expect("acp threads");
            let Some(thread) = threads
                .iter_mut()
                .find(|thread| thread.acp_session_id == session_id)
            else {
                return;
            };
            thread.queued_prompts = queued_count;
            (thread.execution_id.clone(), thread.status.clone())
        };
        self.touch_grok_watchdog(&execution_id);
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": status,
            "text": format!("queued:{queued_count}"),
        }));
    }

    pub(in crate::acp) fn handle_xai_sessions_changed(&self, params: &Value) {
        let entries = params
            .get("upserted")
            .or_else(|| params.get("sessions"))
            .and_then(|value| value.as_array())
            .cloned()
            .unwrap_or_default();
        if entries.is_empty() {
            return;
        }
        let mut emits: Vec<Value> = Vec::new();
        let mut touch_ids: Vec<String> = Vec::new();
        let mut disarm_ids: Vec<String> = Vec::new();
        {
            let mut threads = self.shared.threads.lock().expect("acp threads");
            for entry in entries.iter().take(16) {
                let entry_sid = entry
                    .get("sessionId")
                    .or_else(|| entry.get("id"))
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if entry_sid.is_empty() {
                    continue;
                }
                let Some(thread) = threads
                    .iter_mut()
                    .find(|thread| thread.acp_session_id == entry_sid)
                else {
                    continue;
                };
                touch_ids.push(thread.execution_id.clone());
                if let Some(title) = entry
                    .get("title")
                    .or_else(|| entry.get("name"))
                    .and_then(|value| value.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    thread.title = clip(title, 80);
                    emits.push(json!({
                        "executionId": thread.execution_id,
                        "kind": "title",
                        "title": thread.title,
                    }));
                }
                if let Some(model) = entry
                    .get("model")
                    .or_else(|| entry.get("modelId"))
                    .or_else(|| entry.pointer("/_meta/modelId"))
                    .and_then(|value| value.as_str())
                    .map(str::trim)
                    .filter(|s| {
                        !s.is_empty()
                            && s.len() <= 120
                            && !s.chars().any(|c| c.is_whitespace() || c.is_control())
                    })
                {
                    for opt in &mut thread.config_options {
                        if opt.id == "model" || opt.category == "model" {
                            opt.current_value = Some(model.to_string());
                        }
                    }
                    emits.push(json!({
                        "executionId": thread.execution_id,
                        "kind": "model",
                        "text": model,
                        "status": thread.status,
                    }));
                }
                if let Some(activity) = entry
                    .get("activity")
                    .or_else(|| entry.get("state"))
                    .or_else(|| entry.get("status"))
                    .and_then(|value| value.as_str())
                    .map(|s| s.trim().to_ascii_lowercase())
                {
                    if !thread.watchdog_tripped {
                        let mapped = match activity.as_str() {
                            "idle" => Some("idle"),
                            "waiting" | "ready" => Some("waiting"),
                            "running" | "busy" | "in_progress" | "active" => Some("running"),
                            "cancelled" | "interrupted" => Some("interrupted"),
                            _ => None,
                        };
                        if let Some(next_status) = mapped {
                            if next_status != "running" {
                                disarm_ids.push(thread.execution_id.clone());
                                if thread.thinking_active {
                                    if let Some(started) = thread.thinking_started_at.take() {
                                        thread.thinking_ms = thread
                                            .thinking_ms
                                            .saturating_add(started.elapsed().as_millis() as u64);
                                    }
                                    thread.thinking_active = false;
                                }
                            }
                            thread.status = next_status.into();
                            emits.push(json!({
                                "executionId": thread.execution_id,
                                "kind": "status",
                                "status": thread.status,
                            }));
                        }
                    }
                }
            }
        }
        for id in touch_ids {
            self.touch_grok_watchdog(&id);
        }
        for id in disarm_ids {
            self.disarm_grok_watchdog(&id);
        }
        for payload in emits {
            self.emit(payload);
        }
    }

    pub(in crate::acp) fn apply_update(self: &Arc<Self>, session_id: &str, update: &Value) {
        let cwd = self.shared.meta.lock().expect("acp meta").cwd.clone();
        let kind = update
            .get("sessionUpdate")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let mut threads = self.shared.threads.lock().expect("acp threads");
        let Some(thread) = threads
            .iter_mut()
            .find(|thread| thread.acp_session_id == session_id)
        else {
            return;
        };
        let execution_id = thread.execution_id.clone();
        let thread_harness = thread.harness.clone();
        let skip_durable_record = driver_named(&thread.harness)
            .map(|driver| {
                HarnessDriver::is_replay_update(driver, update, thread.loading_session)
            })
            .unwrap_or(false);
        if thread.loading_session && session_load_replay_went_idle(update) {
            thread.loading_session = false;
        }
        match kind {
            "user_message_chunk" => {
                let text = update
                    .pointer("/content/text")
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if text.is_empty() || is_k5_context_echo(text) {
                    return;
                }
                let msg_id = extract_message_id(update);
                if msg_id.is_some() && thread.consumed_prompt_message_id == msg_id {
                    return;
                }
                let trimmed = text.trim();
                if let Some(expected) = thread.unconsumed_user_prompt.as_deref() {
                    if trimmed == expected {
                        if msg_id.is_some() {
                            thread.consumed_prompt_message_id = msg_id;
                        }
                        thread.unconsumed_user_prompt = None;
                        return;
                    }
                    if let Some(stripped) = expected.strip_prefix(text) {
                        let remainder = stripped.to_string();
                        if msg_id.is_some() {
                            thread.consumed_prompt_message_id = msg_id;
                        }
                        thread.unconsumed_user_prompt = if remainder.is_empty() {
                            None
                        } else {
                            Some(remainder)
                        };
                        return;
                    }
                }
                if thread
                    .messages
                    .last()
                    .is_some_and(|last| last.role == "user" && last.text == trimmed)
                {
                    if msg_id.is_some() {
                        thread.consumed_prompt_message_id = msg_id;
                    }
                    return;
                }
                push_message_with_id(&mut thread.messages, "user", text, msg_id.as_deref());
                let mut payload = json!({
                    "executionId": execution_id,
                    "kind": "message",
                    "role": "user",
                    "text": text.chars().take(TEXT_LIMIT).collect::<String>(),
                    "status": thread.status,
                });
                if let (Some(mid), Some(obj)) = (msg_id, payload.as_object_mut()) {
                    obj.insert("messageId".into(), json!(mid));
                }
                drop(threads);
                self.emit(payload);
            }
            "agent_message_chunk" | "agent_thought_chunk" => {
                let text = update
                    .pointer("/content/text")
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if text.is_empty() {
                    return;
                }
                let msg_id = extract_message_id(update);
                if kind == "agent_message_chunk"
                    && update
                        .get("role")
                        .or_else(|| update.pointer("/content/role"))
                        .and_then(|value| value.as_str())
                        == Some("user")
                {
                    if is_k5_context_echo(text) {
                        return;
                    }
                    if msg_id.is_some() && thread.consumed_prompt_message_id == msg_id {
                        return;
                    }
                    if thread
                        .unconsumed_user_prompt
                        .as_deref()
                        .is_some_and(|expected| expected == text.trim())
                        || thread
                            .messages
                            .last()
                            .is_some_and(|last| last.role == "user" && last.text == text.trim())
                    {
                        if msg_id.is_some() {
                            thread.consumed_prompt_message_id = msg_id;
                        }
                        thread.unconsumed_user_prompt = None;
                        return;
                    }
                }
                if msg_id.is_some() && thread.consumed_prompt_message_id == msg_id {
                    return;
                }
                thread.unconsumed_user_prompt = None;
                let role = if kind == "agent_thought_chunk" {
                    if !thread.thinking_active {
                        thread.thinking_active = true;
                        thread.thinking_started_at = Some(Instant::now());
                    }
                    "thought"
                } else {
                    if thread.thinking_active {
                        if let Some(started) = thread.thinking_started_at.take() {
                            thread.thinking_ms = thread
                                .thinking_ms
                                .saturating_add(started.elapsed().as_millis() as u64);
                        }
                        thread.thinking_active = false;
                    }
                    "agent"
                };
                push_message_with_id(&mut thread.messages, role, text, msg_id.as_deref());
                if role == "agent" {
                    thread.agent_bytes = thread.agent_bytes.saturating_add(text.len());
                }
                let mut payload = json!({
                    "executionId": execution_id,
                    "kind": "message",
                    "role": role,
                    "text": text.chars().take(TEXT_LIMIT).collect::<String>(),
                    "status": thread.status,
                });
                if let (Some(mid), Some(obj)) = (msg_id, payload.as_object_mut()) {
                    obj.insert("messageId".into(), json!(mid));
                }
                drop(threads);
                self.disarm_grok_watchdog(&execution_id);
                self.emit(payload);
            }
            "tool_call" | "tool_call_update" => {
                if thread.thinking_active {
                    if let Some(started) = thread.thinking_started_at.take() {
                        thread.thinking_ms = thread
                            .thinking_ms
                            .saturating_add(started.elapsed().as_millis() as u64);
                    }
                    thread.thinking_active = false;
                }
                let id = update
                    .get("toolCallId")
                    .and_then(|value| value.as_str())
                    .unwrap_or("tool");
                let name = update
                    .get("kind")
                    .or_else(|| update.get("title"))
                    .and_then(|value| value.as_str())
                    .unwrap_or("tool");
                let category = classify_tool_category(name);
                let title = update
                    .get("title")
                    .and_then(|value| value.as_str())
                    .unwrap_or(name);
                let status = update
                    .get("status")
                    .and_then(|value| value.as_str())
                    .unwrap_or("running");
                let target = tool_target(update, &cwd);
                let diff = tool_diff(update, &cwd);
                let sha = tool_sha(update);
                let opened = category == "read";
                if let Some(existing) = thread.tools.iter_mut().find(|tool| tool.id == id) {
                    existing.status = status.to_string();
                    existing.title = clip(title, 80);
                    if !target.is_empty() {
                        existing.target = target.clone();
                    }
                    if !diff.is_empty() {
                        existing.diff = diff.clone();
                    }
                    if !sha.is_empty() {
                        existing.sha = sha.clone();
                    }
                } else {
                    thread.tools.push(ToolRow {
                        id: clip(id, 80),
                        name: clip(name, 40),
                        category: category.to_string(),
                        title: clip(title, 80),
                        status: status.to_string(),
                        target: target.clone(),
                        diff: diff.clone(),
                        sha: sha.clone(),
                    });
                }
                let path = relative_location(update, &cwd);
                let file_status = if opened { "opened" } else { status };
                if let Some(path) = path.clone() {
                    if let Some(existing) = thread.files.iter_mut().find(|file| file.path == path) {
                        if existing.status != "opened" {
                            existing.status = file_status.to_string();
                        }
                    } else {
                        thread.files.push(FileRow {
                            path: path.clone(),
                            status: file_status.to_string(),
                        });
                    }
                    if category == "read" {
                        if !thread.opened_files.iter().any(|file| file.path == path) {
                            thread.opened_files.push(FileRow {
                                path: path.clone(),
                                status: "opened".into(),
                            });
                        }
                    } else if category == "write" {
                        if let Some(existing) = thread
                            .edited_files
                            .iter_mut()
                            .find(|file| file.path == path)
                        {
                            existing.status = status.to_string();
                        } else {
                            thread.edited_files.push(FileRow {
                                path: path.clone(),
                                status: status.to_string(),
                            });
                        }
                    }
                }
                let raw_kind_lower = name.trim().to_ascii_lowercase();
                let mutating_or_exec = matches!(category, "write" | "command")
                    || matches!(
                        raw_kind_lower.as_str(),
                        "create" | "patch" | "replace" | "run" | "exec"
                    );
                let status_lower = status.trim().to_ascii_lowercase();
                let terminal_tool_status = matches!(
                    status_lower.as_str(),
                    "completed" | "failed" | "declined" | "stopped" | "cancelled"
                );
                let any_active_mutating = thread.tools.iter().any(|tool| {
                    let t_status = tool.status.trim().to_ascii_lowercase();
                    let t_name = tool.name.trim().to_ascii_lowercase();
                    !matches!(
                        t_status.as_str(),
                        "completed" | "failed" | "declined" | "stopped" | "cancelled"
                    ) && (matches!(tool.category.as_str(), "write" | "command")
                        || matches!(t_name.as_str(), "create" | "patch" | "replace" | "run" | "exec"))
                });
                let watchdog_tripped = thread.watchdog_tripped;
                let tool_name = clip(name, 40);
                let file_path = path.clone();
                let edits_files = category == "write";
                let payload = json!({
                    "executionId": execution_id,
                    "kind": "tool",
                    "toolId": id,
                    "toolName": tool_name,
                    "toolCategory": category,
                    "title": clip(title, 80),
                    "status": status,
                    "target": target,
                    "path": path,
                    "opened": opened,
                    "diff": diff,
                    "sha": sha,
                });
                drop(threads);
                if thread_harness == "grok-build" && !watchdog_tripped {
                    if !terminal_tool_status && mutating_or_exec {
                        self.arm_grok_watchdog(&execution_id, session_id);
                    } else if terminal_tool_status && !any_active_mutating {
                        self.disarm_grok_watchdog(&execution_id);
                    } else if any_active_mutating {
                        self.touch_grok_watchdog(&execution_id);
                    }
                }
                self.emit(payload);
                if !skip_durable_record && (status == "completed" || status == "failed") {
                    self.record(
                        &execution_id,
                        "tool_completed",
                        json!({
                            "label": clip(title, 60),
                            "toolName": tool_name,
                            "outcome": if status == "completed" { "succeeded" } else { "failed" },
                            "status": "completed",
                            "harness": thread_harness,
                        }),
                    );
                    if edits_files {
                        if let Some(path) = file_path {
                            self.record(
                                &execution_id,
                                "file_changed",
                                json!({
                                    "label": "File edit",
                                    "path": path,
                                    "status": "completed",
                                    "harness": thread_harness,
                                }),
                            );
                        }
                    }
                }
            }
            "state_update" => {
                let state = update
                    .get("state")
                    .and_then(|value| value.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                let stop_reason = update
                    .get("stopReason")
                    .or_else(|| update.pointer("/_meta/stopReason"))
                    .and_then(|value| value.as_str())
                    .map(|s| s.trim().to_ascii_lowercase());
                let model_id = update
                    .pointer("/_meta/modelId")
                    .or_else(|| update.get("modelId"))
                    .and_then(|value| value.as_str())
                    .map(str::trim)
                    .filter(|s| {
                        !s.is_empty()
                            && s.len() <= 120
                            && !s.chars().any(|c| c.is_whitespace() || c.is_control())
                    })
                    .map(str::to_string);
                if let Some(ref reason) = stop_reason {
                    thread.pending_stop_reason = Some(reason.clone());
                }
                if !thread.watchdog_tripped {
                    let next_status = if stop_reason.as_deref() == Some("cancelled")
                        || state == "cancelled"
                    {
                        Some("interrupted")
                    } else {
                        match state.as_str() {
                            "idle" => Some("idle"),
                            "waiting" => Some("waiting"),
                            "running" | "in_progress" | "active" | "streaming" => Some("running"),
                            _ => stop_reason.as_deref().map(|_| "waiting"),
                        }
                    };
                    if let Some(next_status) = next_status {
                        if next_status != "running" {
                            thread.unconsumed_user_prompt = None;
                            if thread.thinking_active {
                                if let Some(started) = thread.thinking_started_at.take() {
                                    thread.thinking_ms = thread
                                        .thinking_ms
                                        .saturating_add(started.elapsed().as_millis() as u64);
                                }
                                thread.thinking_active = false;
                            }
                        }
                        thread.status = next_status.into();
                    }
                }
                if let Some(ref mid) = model_id {
                    for opt in &mut thread.config_options {
                        if opt.id == "model" || opt.category == "model" {
                            opt.current_value = Some(mid.clone());
                        }
                    }
                }
                let final_status = thread.status.clone();
                drop(threads);
                if final_status != "running" {
                    self.disarm_grok_watchdog(&execution_id);
                }
                if let Some(mid) = model_id {
                    self.emit(json!({
                        "executionId": execution_id,
                        "kind": "model",
                        "text": mid,
                        "status": final_status,
                    }));
                }
                self.emit(json!({
                    "executionId": execution_id,
                    "kind": "status",
                    "status": final_status,
                }));
            }
            "plan" => {
                let entries = update
                    .get("entries")
                    .and_then(|value| value.as_array())
                    .cloned()
                    .unwrap_or_default();
                thread.plan = entries
                    .iter()
                    .take(12)
                    .filter_map(|entry| {
                        let title = entry.get("content").and_then(|value| value.as_str())?;
                        let status = entry
                            .get("status")
                            .and_then(|value| value.as_str())
                            .unwrap_or("pending");
                        Some(PlanRow {
                            title: clip(title, 80),
                            status: status.to_string(),
                        })
                    })
                    .collect();
                let step_count = thread.plan.len();
                let payload = json!({
                    "executionId": execution_id,
                    "kind": "plan",
                    "entries": thread.plan,
                    "status": thread.status,
                });
                drop(threads);
                self.emit(payload);
                if skip_durable_record {
                    return;
                }
                self.record(
                    &execution_id,
                    "plan_updated",
                    json!({
                        "label": "Plan updated",
                        "status": "running",
                        "stepCount": step_count,
                        "harness": thread_harness,
                    }),
                );
            }
            "session_info_update" => {
                let title = update
                    .get("title")
                    .or_else(|| update.get("name"))
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if !title.is_empty() {
                    thread.title = clip(title, 80);
                    let payload = json!({
                        "executionId": execution_id,
                        "kind": "title",
                        "title": thread.title,
                    });
                    drop(threads);
                    self.emit(payload);
                }
            }
            "usage_update" => {
                let used = update
                    .get("used")
                    .or_else(|| update.get("usedTokens"))
                    .and_then(|value| value.as_u64());
                let size = update
                    .get("size")
                    .or_else(|| update.get("limit"))
                    .and_then(|value| value.as_u64());
                if let (Some(used), Some(size)) = (used, size) {
                    thread.usage = format!("{used}/{size}");
                    let payload = json!({
                        "executionId": execution_id,
                        "kind": "usage",
                        "text": thread.usage,
                    });
                    drop(threads);
                    self.emit(payload);
                }
            }
            "config_option_update" => {
                let mut changed = false;
                if let Some(arr) = update.get("configOptions").and_then(Value::as_array) {
                    let parsed: Vec<ConfigOptionDto> = arr
                        .iter()
                        .take(16)
                        .filter_map(parse_config_option_dto)
                        .collect();
                    if !parsed.is_empty() {
                        thread.config_options = parsed;
                        changed = true;
                    }
                } else if let Some(config_id) = update
                    .get("configId")
                    .or_else(|| update.get("id"))
                    .and_then(Value::as_str)
                    .filter(|value| usable_id(value))
                {
                    let next_value = update
                        .get("currentValue")
                        .or_else(|| update.get("value"))
                        .and_then(Value::as_str)
                        .filter(|value| config_option_value_ok(value))
                        .map(str::to_string);
                    let next_choices: Option<Vec<ConfigOptionChoiceDto>> =
                        update.get("options").and_then(Value::as_array).map(|items| {
                            items
                                .iter()
                                .take(64)
                                .filter_map(parse_config_option_choice)
                                .collect()
                        });
                    if let Some(existing) =
                        thread.config_options.iter_mut().find(|opt| opt.id == config_id)
                    {
                        if let Some(val) = next_value {
                            existing.current_value = Some(val);
                            changed = true;
                        }
                        if let Some(choices) = next_choices {
                            existing.options = choices;
                            changed = true;
                        }
                    } else if let Some(parsed) = parse_config_option_dto(update) {
                        thread.config_options.push(parsed);
                        changed = true;
                    }
                }
                if changed {
                    let snapshot = thread.config_options.clone();
                    let status = thread.status.clone();
                    drop(threads);
                    self.emit_config_options(&execution_id, &snapshot, &status);
                }
            }
            "current_mode_update" => {
                if let Some(mode_id) = update
                    .get("currentModeId")
                    .or_else(|| update.get("modeId"))
                    .and_then(Value::as_str)
                    .filter(|value| config_option_value_ok(value))
                {
                    let mut changed = false;
                    if let Some(opt) = thread.config_options.iter_mut().find(|opt| opt.id == "mode")
                    {
                        opt.current_value = Some(mode_id.to_string());
                        changed = true;
                    }
                    if changed {
                        let snapshot = thread.config_options.clone();
                        let status = thread.status.clone();
                        drop(threads);
                        self.emit_config_options(&execution_id, &snapshot, &status);
                    }
                }
            }
            _ => {}
        }
    }

    pub(in crate::acp) fn record(&self, execution_id: &str, activity: &str, body: Value) {
        let observation_id = uuid::Uuid::new_v4().simple().to_string();
        let payload = build_record_body(execution_id, activity, &observation_id, body);
        #[cfg(test)]
        {
            self.shared
                .recorded_for_test
                .lock()
                .expect("acp recorded_for_test")
                .push(payload.clone());
        }
        let token = self
            .shared
            .meta
            .lock()
            .expect("acp meta")
            .session_token
            .clone();
        if token.is_empty() {
            return;
        }
        let Ok(text) = serde_json::to_string(&payload) else {
            return;
        };
        let _ = LocalAdmissionAuthority::default().post_acp_activity(&token, &text);
    }

    pub(in crate::acp) fn emit(&self, payload: Value) {
        #[cfg(test)]
        {
            self.shared
                .emitted_for_test
                .lock()
                .expect("acp emitted_for_test")
                .push(payload.clone());
        }
        let app = self.shared.app.lock().expect("acp app");
        if let Some(app) = app.as_ref() {
            let _ = app.emit_to(OPERATOR, "nous://acp", payload);
        }
    }

    #[allow(dead_code)]
    pub(in crate::acp) fn execution_for_session(&self, session_id: &str) -> Option<String> {
        self.shared
            .threads
            .lock()
            .expect("acp threads")
            .iter()
            .find(|thread| thread.acp_session_id == session_id)
            .map(|thread| thread.execution_id.clone())
    }
}

pub(in crate::acp) fn build_record_body(
    execution_id: &str,
    activity: &str,
    observation_id: &str,
    mut body: Value,
) -> Value {
    if let Some(object) = body.as_object_mut() {
        object.insert("executionId".into(), json!(execution_id));
        object.insert("activity".into(), json!(activity));
        object.insert("observationId".into(), json!(observation_id));
    }
    body
}

#[cfg(test)]
mod tests {
    use super::harnesses::cursor::{accept_model, read_model_options};
    use super::harnesses::choose_auth_method;
    use super::permissions::{path_in_workspace, PermissionEvaluation};
    use super::protocol::{relative_location, tool_diff, tool_sha};
    use super::*;

    #[test]
    fn auth_prefers_an_api_key_method_only_when_one_is_present() {
        let methods = vec!["cached_token".into(), "xai.api_key".into()];
        assert!(matches!(
            choose_auth_method(&methods, true),
            AuthChoice::Use("xai.api_key")
        ));
        assert!(matches!(
            choose_auth_method(&methods, false),
            AuthChoice::Use("cached_token")
        ));
        assert!(matches!(
            choose_auth_method(&["cursor_login".into()], false),
            AuthChoice::Use("cursor_login")
        ));
        assert!(matches!(
            choose_auth_method(&["oauth-personal".into(), "gemini-api-key".into()], false),
            AuthChoice::Use("oauth-personal")
        ));
        assert!(matches!(choose_auth_method(&[], false), AuthChoice::Skip));
        assert!(matches!(
            choose_auth_method(&["other".into()], false),
            AuthChoice::Required
        ));
    }

    #[test]
    fn a_cursor_model_must_be_a_safe_id_and_one_the_cli_advertised() {
        assert!(accept_model("", &[]));
        assert!(accept_model("default", &[]));
        assert!(accept_model("gpt-5", &[]));
        assert!(!accept_model("has space", &[]));
        assert!(!accept_model(
            "not-advertised",
            &[ModelChoice {
                id: "gpt-5".into(),
                label: "GPT-5".into(),
            }]
        ));
        assert!(accept_model(
            "gpt-5",
            &[ModelChoice {
                id: "gpt-5".into(),
                label: "GPT-5".into(),
            }]
        ));
        let listed = read_model_options(&json!({
            "models": { "availableModels": [{ "modelId": "gpt-5", "name": "GPT-5" }] }
        }));
        assert_eq!(listed[0].id, "gpt-5");
        assert_eq!(listed[0].label, "GPT-5");
    }

    #[test]
    fn a_tool_update_keeps_a_workspace_diff_and_a_sha() {
        let cwd = Path::new("/work/nous");
        let update = json!({
            "kind": "edit",
            "content": [{ "type": "diff", "path": "src/lib/api.ts", "oldText": "a", "newText": "b" }],
            "rawOutput": { "sha": "abc123def456" }
        });
        assert!(tool_diff(&update, cwd).contains("src/lib/api.ts"));
        assert_eq!(tool_sha(&update), "abc123def456");
        let outside = json!({
            "content": [{ "type": "diff", "path": "/etc/passwd", "oldText": "x", "newText": "y" }],
            "rawOutput": { "sha": "not a sha" }
        });
        assert!(tool_diff(&outside, cwd).is_empty());
        assert!(tool_sha(&outside).is_empty());
    }

    #[test]
    fn a_permission_outside_the_workspace_is_denied() {
        let cwd = Path::new("/work/nous");
        assert!(path_in_workspace("src/lib/api.ts", cwd));
        assert!(!path_in_workspace("../secrets.env", cwd));
        assert!(!path_in_workspace("/etc/passwd", cwd));
        assert!(path_in_workspace("/work/nous/README.md", cwd));
        let policy = PermissionPolicy::default();
        let mut grants = ThreadGrantMap::default();
        let inside = json!({ "options": [{ "optionId": "allow" }, { "optionId": "reject" }], "path": "README.md" });
        assert!(matches!(
            evaluate_permission(&inside, cwd, &policy, &mut grants, "exec-1", Instant::now())
                .evaluation,
            PermissionEvaluation::Allowed {
                reason_code: "inside_workspace",
                ..
            }
        ));
        let outside = json!({ "options": [{ "optionId": "allow" }, { "optionId": "reject" }], "path": "/etc/passwd" });
        assert!(matches!(
            evaluate_permission(&outside, cwd, &policy, &mut grants, "exec-1", Instant::now())
                .evaluation,
            PermissionEvaluation::Denied {
                reason_code: "outside_workspace",
                ..
            }
        ));
    }

    #[test]
    fn an_absolute_tool_path_is_not_recorded() {
        let cwd = Path::new("/work/nous");
        let update = json!({ "locations": [{ "path": "/tmp/secret.ts" }] });
        assert!(relative_location(&update, cwd).is_none());
        let update = json!({ "locations": [{ "path": "src/lib/api.ts" }] });
        assert_eq!(
            relative_location(&update, cwd).as_deref(),
            Some("src/lib/api.ts")
        );
    }

    #[test]
    fn threads_preserve_original_harness_after_select() {
        let runtime = AcpRuntime::new();
        {
            let mut threads = runtime.shared.threads.lock().expect("acp threads");
            threads.push(Thread {
                execution_id: "exec-1".into(),
                acp_session_id: "acp-1".into(),
                harness: "grok-build".into(),
                title: "Grok work".into(),
                status: "waiting".into(),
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
        }
        assert!(runtime.select("cursor-agent").ok);
        assert!(runtime.select("agy").ok);
        let snapshots = runtime.threads();
        assert_eq!(snapshots.len(), 1);
        assert_eq!(snapshots[0].harness, "grok-build");
    }

    #[test]
    fn apply_update_separates_opened_and_edited_files_for_abs_workspace_paths() {
        let runtime = AcpRuntime::new();
        let cwd = Path::new("/work/nous");
        {
            runtime.shared.meta.lock().expect("acp meta").cwd = cwd.to_path_buf();
            runtime.shared.threads.lock().expect("acp threads").push(Thread {
                execution_id: "exec-2".into(),
                acp_session_id: "acp-2".into(),
                harness: "agy".into(),
                title: "New thread".into(),
                status: "running".into(),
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
        }
        runtime.apply_update(
            "acp-2",
            &json!({
                "sessionUpdate": "tool_call",
                "toolCallId": "r1",
                "kind": "view",
                "status": "completed",
                "locations": [{ "path": "/work/nous/src/lib/acp-types.ts" }]
            }),
        );
        runtime.apply_update(
            "acp-2",
            &json!({
                "sessionUpdate": "tool_call",
                "toolCallId": "w1",
                "kind": "edit",
                "status": "completed",
                "locations": [{ "path": "/work/nous/src-tauri/src/acp/mod.rs" }]
            }),
        );
        let snap = &runtime.threads()[0];
        assert_eq!(snap.opened_files.len(), 1);
        assert_eq!(snap.opened_files[0].path, "src/lib/acp-types.ts");
        assert_eq!(snap.edited_files.len(), 1);
        assert_eq!(snap.edited_files[0].path, "src-tauri/src/acp/mod.rs");
        assert_eq!(snap.files.len(), 2);
    }

    #[test]
    fn shutdown_terminates_and_reaps_dummy_child_within_two_seconds() {
        let runtime = AcpRuntime::new();
        let mut child = if cfg!(windows) {
            Command::new("ping")
                .args(["-n", "30", "127.0.0.1"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn dummy windows child")
        } else {
            Command::new("sleep")
                .arg("30")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn dummy unix child")
        };
        assert!(child.try_wait().expect("try_wait before").is_none());
        *runtime.shared.child.lock().expect("acp child") = Some(child);

        let started = Instant::now();
        let reaped = runtime.shutdown(Duration::from_secs(2));
        assert!(reaped, "shutdown must reap live child within deadline");
        assert!(started.elapsed() <= Duration::from_secs(2));
        assert!(runtime.shared.child.lock().expect("acp child").is_none());
    }

    #[test]
    fn reap_child_returns_exit_status_and_handles_empty_slot() {
        let mut empty: Option<Child> = None;
        assert!(matches!(
            reap_child(&mut empty, Duration::from_millis(50)),
            ReapOutcome::NoChild
        ));
        let mut child = Some(if cfg!(windows) {
            Command::new("ping")
                .args(["-n", "30", "127.0.0.1"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn dummy windows child")
        } else {
            Command::new("sleep")
                .arg("30")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn dummy unix child")
        });
        assert!(matches!(
            reap_child(&mut child, Duration::from_secs(2)),
            ReapOutcome::Reaped(_)
        ));
        assert!(child.is_none());
    }

    #[test]
    fn thought_chunks_track_thinking_active_and_settle_on_agent_reply() {
        let runtime = AcpRuntime::new();
        runtime.shared.threads.lock().expect("acp threads").push(Thread {
            execution_id: "exec-think".into(),
            acp_session_id: "acp-think".into(),
            harness: "agy".into(),
            title: "New thread".into(),
            status: "running".into(),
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
        runtime.apply_update(
            "acp-think",
            &json!({
                "sessionUpdate": "agent_thought_chunk",
                "content": { "type": "text", "text": "Checking types..." }
            }),
        );
        assert!(runtime.threads()[0].thinking_active);
        runtime.apply_update(
            "acp-think",
            &json!({
                "sessionUpdate": "agent_message_chunk",
                "content": { "type": "text", "text": "Done." }
            }),
        );
        let settled = &runtime.threads()[0];
        assert!(!settled.thinking_active);
        assert_eq!(settled.messages.len(), 2);
    }

    fn push_test_thread(runtime: &Arc<AcpRuntime>, execution_id: &str, acp_session_id: &str) {
        runtime.shared.threads.lock().expect("acp threads").push(Thread {
            execution_id: execution_id.into(),
            acp_session_id: acp_session_id.into(),
            harness: "grok-build".into(),
            title: "New thread".into(),
            status: "running".into(),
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
    }

    #[cfg(unix)]
    fn attach_echo_pipe(runtime: &Arc<AcpRuntime>) -> BufReader<std::process::ChildStdout> {
        let mut child = Command::new("cat")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn cat pipe");
        let stdin = child.stdin.take().expect("cat stdin");
        let stdout = child.stdout.take().expect("cat stdout");
        *runtime.shared.stdin.lock().expect("acp stdin") = Some(stdin);
        *runtime.shared.child.lock().expect("acp child") = Some(child);
        BufReader::new(stdout)
    }

    fn assert_closed_permission_record(entry: &Value) {
        let obj = entry.as_object().expect("recorded JSON object");
        let allowed_keys: std::collections::BTreeSet<&str> = match obj
            .get("activity")
            .and_then(|v| v.as_str())
        {
            Some("permission_decided") => [
                "executionId",
                "activity",
                "observationId",
                "label",
                "harness",
                "decision",
                "reasonCode",
                "toolKind",
                "status",
            ]
            .into_iter()
            .collect(),
            Some("permission_policy_changed") => [
                "executionId",
                "activity",
                "observationId",
                "label",
                "harness",
                "decision",
                "reasonCode",
                "status",
            ]
            .into_iter()
            .collect(),
            other => panic!("unexpected recorded activity: {other:?}"),
        };
        let actual_keys: std::collections::BTreeSet<&str> =
            obj.keys().map(String::as_str).collect();
        assert_eq!(actual_keys, allowed_keys, "closed key set violated: {entry}");
    }

    #[test]
    fn drop_in_permission_commands_are_auto_registered_by_build_script() {
        for cmd in [
            "acp_respond_permission",
            "acp_permission_policy",
            "acp_pending_permissions",
        ] {
            assert!(
                commands::is_registered(cmd),
                "{cmd} must be registered in commands_gen"
            );
        }
    }

    #[test]
    fn permission_policy_updates_emit_bounded_fact_and_never_widen_outside_workspace() {
        let runtime = AcpRuntime::new();
        push_test_thread(&runtime, "exec-pol", "acp-pol");

        let updated = runtime.update_permission_policy(false, true, Some(true));
        assert!(!updated.auto_allow_workspace);
        assert!(updated.ask_pathless_commands);
        assert!(updated.ask_all_writes);
        assert_eq!(runtime.permission_policy(), updated);

        runtime.set_permission_policy(PermissionPolicy::default());
        assert_eq!(runtime.permission_policy(), PermissionPolicy::default());

        let recorded = runtime
            .shared
            .recorded_for_test
            .lock()
            .expect("recorded")
            .clone();
        assert_eq!(recorded.len(), 1);
        assert_closed_permission_record(&recorded[0]);
        assert_eq!(recorded[0]["activity"], "permission_policy_changed");
        assert_eq!(recorded[0]["reasonCode"], "policy_updated");

        // Outside workspace remains Denied even with auto_allow_workspace = true.
        let dir = tempfile::tempdir().expect("tempdir");
        *runtime.shared.meta.lock().expect("acp meta") = Meta {
            harness: "grok-build".into(),
            model: String::new(),
            models: Vec::new(),
            ready: false,
            reason: None,
            session_token: String::new(),
            cwd: dir.path().to_path_buf(),
        };
        let out_line = json!({
            "jsonrpc": "2.0",
            "id": 91,
            "method": "session/request_permission",
            "params": {
                "sessionId": "acp-pol",
                "toolCall": {
                    "kind": "edit",
                    "title": "Edit /etc/passwd",
                    "locations": [{ "path": "/etc/passwd" }]
                },
                "options": [{ "optionId": "allow_once", "kind": "allow_once" }, { "optionId": "reject_once", "kind": "reject_once" }]
            }
        });
        runtime.on_line(&out_line.to_string());
        let recorded = runtime
            .shared
            .recorded_for_test
            .lock()
            .expect("recorded")
            .clone();
        assert_eq!(recorded.len(), 2);
        assert_closed_permission_record(&recorded[1]);
        assert_eq!(recorded[1]["decision"], "denied");
        assert_eq!(recorded[1]["reasonCode"], "outside_workspace");
    }

    #[cfg(unix)]
    #[test]
    fn pending_pathless_permission_does_not_block_reader_and_allows_interrupt_and_respond() {
        let dir = tempfile::tempdir().expect("tempdir");
        let runtime = AcpRuntime::new();
        runtime.shared.meta.lock().expect("acp meta").cwd = dir.path().to_path_buf();
        push_test_thread(&runtime, "exec-nb", "acp-nb");
        let mut reader = attach_echo_pipe(&runtime);

        let req = json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "session/request_permission",
            "params": {
                "sessionId": "acp-nb",
                "toolCall": {
                    "kind": "command",
                    "title": "Run cargo check",
                    "rawInput": { "command": "cargo check" }
                },
                "options": [
                    { "optionId": "allow_once", "label": "Approve", "kind": "allow_once" },
                    { "optionId": "reject_once", "label": "Decline", "kind": "reject_once" }
                ]
            }
        });
        let started = Instant::now();
        runtime.on_line(&req.to_string());
        assert!(
            started.elapsed() < Duration::from_millis(250),
            "on_line must return immediately for AskUser permission"
        );

        // Stdout reader thread continues processing agent chunks while permission is pending.
        let update_line = json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "acp-nb",
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": { "type": "text", "text": "still streaming" }
                }
            }
        });
        runtime.on_line(&update_line.to_string());
        assert_eq!(runtime.threads()[0].messages.len(), 1);

        let pending = runtime.pending_permissions(Some("exec-nb"));
        assert_eq!(pending.len(), 1);
        let request_id = pending[0].request_id.clone();

        // Fail closed on missing request_id and invalid option_id.
        assert_eq!(
            runtime.respond_permission("missing-req", "allow_once", false).reason.as_deref(),
            Some("unknown_request")
        );
        assert_eq!(
            runtime.respond_permission(&request_id, "bogus_option", false).reason.as_deref(),
            Some("invalid_option")
        );
        assert_eq!(runtime.pending_permissions(Some("exec-nb")).len(), 1);

        // Approve with allow_in_thread = true.
        let reply = runtime.respond_permission(&request_id, "allow_once", true);
        assert!(reply.ok);
        let mut line = String::new();
        reader.read_line(&mut line).expect("read json-rpc reply");
        let sent: Value = serde_json::from_str(&line).expect("parse reply");
        assert_eq!(sent["id"], 7);
        assert_eq!(sent["result"]["outcome"]["outcome"], "selected");
        assert_eq!(sent["result"]["outcome"]["optionId"], "allow_once");

        // Next pathless command in same (exec-nb, command) uses thread allow immediately.
        let req2 = json!({
            "jsonrpc": "2.0",
            "id": 8,
            "method": "session/request_permission",
            "params": {
                "sessionId": "acp-nb",
                "toolCall": { "kind": "command", "title": "Run second command", "rawInput": { "command": "ls" } },
                "options": [{ "optionId": "allow_once", "kind": "allow_once" }]
            }
        });
        runtime.on_line(&req2.to_string());
        let mut line2 = String::new();
        reader.read_line(&mut line2).expect("read thread-allow reply");
        let sent2: Value = serde_json::from_str(&line2).expect("parse reply 2");
        assert_eq!(sent2["id"], 8);

        // New pending permission can be interrupted immediately; interrupt also clears thread grants.
        {
            let mut grants = runtime.shared.thread_grants.lock().expect("grants");
            assert_eq!(grants.len(), 1);
            grants.clear_all();
        }
        let req3 = json!({
            "jsonrpc": "2.0",
            "id": 9,
            "method": "session/request_permission",
            "params": {
                "sessionId": "acp-nb",
                "toolCall": { "kind": "command", "title": "Third cmd", "rawInput": { "command": "pwd" } }
            }
        });
        runtime.on_line(&req3.to_string());
        assert_eq!(runtime.pending_permissions(None).len(), 1);

        let intr = runtime.interrupt("exec-nb");
        assert!(intr.ok);
        assert!(runtime.pending_permissions(None).is_empty());
        assert!(runtime.shared.thread_grants.lock().expect("grants").is_empty());

        let mut cancel_line = String::new();
        reader.read_line(&mut cancel_line).expect("read cancel");
        let cancel_msg: Value = serde_json::from_str(&cancel_line).expect("parse cancel");
        let mut abort_line = String::new();
        reader.read_line(&mut abort_line).expect("read aborted permission");
        let abort_msg: Value = serde_json::from_str(&abort_line).expect("parse abort");
        assert!(
            cancel_msg["method"] == "session/cancel" || abort_msg["method"] == "session/cancel"
        );

        let recorded = runtime
            .shared
            .recorded_for_test
            .lock()
            .expect("recorded")
            .clone();
        assert!(recorded.iter().any(|r| r["reasonCode"] == "thread_allow_granted"));
        assert!(recorded.iter().any(|r| r["reasonCode"] == "thread_allow_used"));
        for item in &recorded {
            assert_closed_permission_record(item);
        }

        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    #[cfg(unix)]
    #[test]
    fn unapproved_pending_permission_times_out_fail_closed_and_shutdown_clears_grants() {
        let dir = tempfile::tempdir().expect("tempdir");
        let runtime = AcpRuntime::new();
        runtime.shared.meta.lock().expect("acp meta").cwd = dir.path().to_path_buf();
        *runtime.shared.permission_timeout.lock().expect("timeout") = Duration::from_millis(40);
        push_test_thread(&runtime, "exec-to", "acp-to");
        let mut reader = attach_echo_pipe(&runtime);

        runtime.shared.thread_grants.lock().expect("grants").grant(
            "exec-to",
            "command",
            Instant::now(),
        );
        assert!(runtime.shutdown(Duration::from_secs(2)));
        assert!(runtime.shared.thread_grants.lock().expect("grants").is_empty());
        drop(reader);

        // Re-attach pipe and verify timeout emits cancelled + `permission_timeout`.
        reader = attach_echo_pipe(&runtime);
        let req = json!({
            "jsonrpc": "2.0",
            "id": 15,
            "method": "session/request_permission",
            "params": {
                "sessionId": "acp-to",
                "toolCall": { "kind": "command", "title": "Timed out cmd", "rawInput": { "command": "whoami" } }
            }
        });
        runtime.on_line(&req.to_string());

        let mut timed_out_line = String::new();
        reader
            .read_line(&mut timed_out_line)
            .expect("read timeout response");
        let parsed: Value = serde_json::from_str(&timed_out_line).expect("parse timeout json");
        assert_eq!(parsed["id"], 15);
        assert_eq!(parsed["result"]["outcome"]["outcome"], "cancelled");

        // Wait briefly for the worker thread to finish recording right after write_line.
        let deadline = Instant::now() + Duration::from_millis(500);
        loop {
            let has_timeout = runtime
                .shared
                .recorded_for_test
                .lock()
                .expect("recorded")
                .iter()
                .any(|item| item["reasonCode"] == "permission_timeout");
            if has_timeout || Instant::now() >= deadline {
                assert!(has_timeout, "expected permission_timeout record");
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }

        let recorded = runtime
            .shared
            .recorded_for_test
            .lock()
            .expect("recorded")
            .clone();
        for item in &recorded {
            assert_closed_permission_record(item);
        }
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    #[test]
    fn grok_xai_extensions_and_state_update_transition_cleanly_to_idle() {
        let runtime = AcpRuntime::new();
        push_test_thread(&runtime, "exec-xai", "acp-xai");

        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "method": "_x.ai/queue/changed",
                "params": {
                    "sessionId": "acp-xai",
                    "queue": [{ "prompt": "secret prompt text must never persist" }, { "prompt": "second" }]
                }
            })
            .to_string(),
        );
        {
            let emitted = runtime
                .shared
                .emitted_for_test
                .lock()
                .expect("emitted")
                .clone();
            assert!(
                emitted
                    .iter()
                    .any(|p| p["kind"] == "status" && p["text"] == "queued:2"),
                "expected queued:2 status emission, got {emitted:?}"
            );
            assert!(
                !format!("{emitted:?}").contains("secret prompt text"),
                "raw queued prompt text must never appear in emissions"
            );
        }

        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "method": "_x.ai/sessions/changed",
                "params": {
                    "upserted": [{
                        "sessionId": "acp-xai",
                        "title": "Harden Grok ACP",
                        "model": "grok-4",
                        "activity": "running"
                    }]
                }
            })
            .to_string(),
        );
        assert_eq!(runtime.threads()[0].title, "Harden Grok ACP");

        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "acp-xai",
                    "update": {
                        "sessionUpdate": "state_update",
                        "state": "idle",
                        "stopReason": "end_turn",
                        "_meta": { "modelId": "grok-4" }
                    }
                }
            })
            .to_string(),
        );
        assert_eq!(runtime.threads()[0].status, "idle");

        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "method": "_x.ai/session/prompt_complete",
                "params": { "sessionId": "acp-xai", "stopReason": "cancelled" }
            })
            .to_string(),
        );
        assert_eq!(runtime.threads()[0].status, "interrupted");
    }

    #[test]
    fn acp_v2_message_id_coalesces_same_id_splits_distinct_ids_and_dedups_prompt_echo() {
        let runtime = AcpRuntime::new();
        push_test_thread(&runtime, "exec-mid", "acp-mid");
        {
            let mut threads = runtime.shared.threads.lock().expect("threads");
            push_message(&mut threads[0].messages, "user", "Explain permissions");
        }

        // Echoed user prompt notification must not duplicate the user message.
        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "acp-mid",
                    "update": {
                        "sessionUpdate": "user_message_chunk",
                        "messageId": "u-1",
                        "content": { "type": "text", "text": "Explain permissions" }
                    }
                }
            })
            .to_string(),
        );
        // Replayed duplicate by consumed messageId must also stay suppressed.
        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "acp-mid",
                    "update": {
                        "sessionUpdate": "user_message_chunk",
                        "messageId": "u-1",
                        "content": { "type": "text", "text": "Explain permissions" }
                    }
                }
            })
            .to_string(),
        );
        assert_eq!(runtime.threads()[0].messages.len(), 1);

        // Two chunks with same messageId coalesce; different messageId starts a new message.
        for (mid, text) in [
            ("a-1", "First "),
            ("a-1", "turn."),
            ("a-2", "Second turn."),
        ] {
            runtime.on_line(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "acp-mid",
                        "update": {
                            "sessionUpdate": "agent_message_chunk",
                            "_meta": { "messageId": mid },
                            "content": { "type": "text", "text": text }
                        }
                    }
                })
                .to_string(),
            );
        }

        let msgs = &runtime.threads()[0].messages;
        assert_eq!(msgs.len(), 3);
        assert_eq!(msgs[0].role, "user");
        assert_eq!(msgs[1].role, "agent");
        assert_eq!(msgs[1].text, "First turn.");
        assert_eq!(msgs[1].message_id.as_deref(), Some("a-1"));
        assert_eq!(msgs[2].role, "agent");
        assert_eq!(msgs[2].text, "Second turn.");
        assert_eq!(msgs[2].message_id.as_deref(), Some("a-2"));

        let emitted = runtime
            .shared
            .emitted_for_test
            .lock()
            .expect("emitted")
            .clone();
        assert!(emitted
            .iter()
            .any(|p| p["kind"] == "message" && p["messageId"] == "a-1"));
    }

    #[cfg(unix)]
    #[test]
    fn mock_grok_permissions_obey_wp04_containment_and_pathless_prompt() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(dir.path().join("src")).expect("mkdir src");
        let runtime = AcpRuntime::new();
        runtime.shared.meta.lock().expect("meta").cwd = dir.path().to_path_buf();
        push_test_thread(&runtime, "exec-gperm", "acp-gperm");
        let mut reader = attach_echo_pipe(&runtime);

        // Inside workspace: auto-allowed.
        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 201,
                "method": "session/request_permission",
                "params": {
                    "sessionId": "acp-gperm",
                    "toolCall": { "kind": "edit", "title": "Edit src/main.rs", "locations": [{ "path": "src/main.rs" }] },
                    "options": [{ "optionId": "allow_once", "kind": "allow_once" }, { "optionId": "reject_once", "kind": "reject_once" }]
                }
            })
            .to_string(),
        );
        let mut l1 = String::new();
        reader.read_line(&mut l1).expect("read allow");
        let p1: Value = serde_json::from_str(&l1).expect("parse allow");
        assert_eq!(p1["id"], 201);
        assert_eq!(p1["result"]["outcome"]["optionId"], "allow_once");

        // Outside workspace: denied.
        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 202,
                "method": "session/request_permission",
                "params": {
                    "sessionId": "acp-gperm",
                    "toolCall": { "kind": "read", "title": "Read /etc/passwd", "locations": [{ "path": "/etc/passwd" }] },
                    "options": [{ "optionId": "allow_once", "kind": "allow_once" }, { "optionId": "reject_once", "kind": "reject_once" }]
                }
            })
            .to_string(),
        );
        let mut l2 = String::new();
        reader.read_line(&mut l2).expect("read deny");
        let p2: Value = serde_json::from_str(&l2).expect("parse deny");
        assert_eq!(p2["id"], 202);
        assert_eq!(p2["result"]["outcome"]["optionId"], "reject_once");

        // Pathless command: emits permission_pending without blocking.
        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 203,
                "method": "session/request_permission",
                "params": {
                    "sessionId": "acp-gperm",
                    "toolCall": { "kind": "command", "title": "Run tests", "rawInput": { "command": "cargo test" } }
                }
            })
            .to_string(),
        );
        assert_eq!(runtime.pending_permissions(Some("exec-gperm")).len(), 1);
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    #[cfg(unix)]
    #[test]
    fn grok_permission_silence_watchdog_aborts_stalled_tool_turn_without_hanging() {
        let runtime = AcpRuntime::new();
        runtime.set_grok_permission_watchdog_timeout(Duration::from_millis(50));
        push_test_thread(&runtime, "exec-wd", "acp-wd");
        let reader = attach_echo_pipe(&runtime);
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = reader;
            loop {
                let mut line = String::new();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if tx.send(line).is_err() {
                            break;
                        }
                    }
                }
            }
        });

        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "acp-wd",
                    "update": {
                        "sessionUpdate": "tool_call",
                        "toolCallId": "edit-stall",
                        "kind": "write",
                        "title": "Write file",
                        "status": "inProgress"
                    }
                }
            })
            .to_string(),
        );

        let cancel_line = rx
            .recv_timeout(Duration::from_millis(400))
            .expect("watchdog must write session/cancel within timeout");
        let cancel: Value = serde_json::from_str(&cancel_line).expect("parse cancel");
        assert_eq!(cancel["method"], "session/cancel");
        assert_eq!(cancel["params"]["sessionId"], "acp-wd");

        let deadline = Instant::now() + Duration::from_millis(500);
        loop {
            let emitted = runtime
                .shared
                .emitted_for_test
                .lock()
                .expect("emitted")
                .clone();
            let recorded = runtime
                .shared
                .recorded_for_test
                .lock()
                .expect("recorded")
                .clone();
            let has_emit = emitted
                .iter()
                .any(|p| p["kind"] == "status" && p["text"] == "grok_not_honoring_permissions");
            let has_rec = recorded.iter().any(|r| {
                r["activity"] == "turn_cancelled"
                    && r["outcome"] == "blocked"
                    && r["reasonCode"] == "grok_not_honoring_permissions"
            });
            if (has_emit && has_rec) || Instant::now() >= deadline {
                assert!(has_emit, "expected watchdog status emission, got {emitted:?}");
                assert!(has_rec, "expected watchdog turn_cancelled record, got {recorded:?}");
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let final_recorded = runtime
            .shared
            .recorded_for_test
            .lock()
            .expect("recorded")
            .clone();
        let cancelled = final_recorded
            .iter()
            .find(|r| r["activity"] == "turn_cancelled")
            .expect("turn_cancelled record");
        let keys: std::collections::BTreeSet<&str> = cancelled
            .as_object()
            .expect("turn_cancelled obj")
            .keys()
            .map(String::as_str)
            .collect();
        let expected_keys: std::collections::BTreeSet<&str> = [
            "executionId",
            "activity",
            "observationId",
            "label",
            "status",
            "outcome",
            "reasonCode",
            "harness",
        ]
        .into_iter()
        .collect();
        assert_eq!(keys, expected_keys);
        assert_eq!(runtime.threads()[0].status, "interrupted");
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    #[cfg(unix)]
    #[test]
    fn grok_watchdog_disarms_on_permission_and_tool_completion_and_arms_on_stderr_hint() {
        let dir = tempfile::tempdir().expect("tempdir");
        let runtime = AcpRuntime::new();
        std::fs::create_dir_all(dir.path().join("src")).expect("mkdir src");
        runtime.shared.meta.lock().expect("meta").cwd = dir.path().to_path_buf();
        runtime.set_grok_permission_watchdog_timeout(Duration::from_millis(60));
        push_test_thread(&runtime, "exec-wd-ok", "acp-wd-ok");
        let _reader = attach_echo_pipe(&runtime);

        // Start a write tool, then issue session/request_permission => watchdog MUST disarm.
        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "acp-wd-ok",
                    "update": {
                        "sessionUpdate": "tool_call",
                        "toolCallId": "t-1",
                        "kind": "write",
                        "status": "inProgress"
                    }
                }
            })
            .to_string(),
        );
        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 301,
                "method": "session/request_permission",
                "params": {
                    "sessionId": "acp-wd-ok",
                    "toolCall": { "kind": "edit", "locations": [{ "path": "src/ok.rs" }] },
                    "options": [{ "optionId": "allow_once", "kind": "allow_once" }]
                }
            })
            .to_string(),
        );
        std::thread::sleep(Duration::from_millis(120));
        assert_eq!(runtime.threads()[0].status, "running");

        // Complete tool after re-arming => also disarms cleanly.
        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "acp-wd-ok",
                    "update": {
                        "sessionUpdate": "tool_call_update",
                        "toolCallId": "t-1",
                        "kind": "write",
                        "status": "completed"
                    }
                }
            })
            .to_string(),
        );
        std::thread::sleep(Duration::from_millis(120));
        assert_eq!(runtime.threads()[0].status, "running");

        // Interactive stderr confirmation hint on a running grok-build turn arms watchdog.
        runtime.check_stderr_hint("approve command? [y/n]");
        let deadline = Instant::now() + Duration::from_millis(400);
        loop {
            if runtime.threads()[0].status == "interrupted" || Instant::now() >= deadline {
                assert_eq!(runtime.threads()[0].status, "interrupted");
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    #[cfg(unix)]
    #[test]
    fn mock_grok_prompt_turn_echo_dedup_and_watchdog_unblocks_prompt() {
        let runtime = AcpRuntime::new();
        runtime.set_grok_permission_watchdog_timeout(Duration::from_millis(60));
        {
            let mut threads = runtime.shared.threads.lock().expect("threads");
            threads.push(Thread {
                execution_id: "exec-turn".into(),
                acp_session_id: "acp-turn".into(),
                harness: "grok-build".into(),
                title: "New thread".into(),
                status: "waiting".into(),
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
        }
        let reader = attach_echo_pipe(&runtime);
        let rt_for_peer = Arc::clone(&runtime);
        std::thread::spawn(move || {
            let mut reader = reader;
            let mut first_line = String::new();
            if reader.read_line(&mut first_line).is_ok() {
                // Mock grok echoes the user prompt, then stalls on an unpermissioned write tool.
                rt_for_peer.on_line(
                    &json!({
                        "jsonrpc": "2.0",
                        "method": "session/update",
                        "params": {
                            "sessionId": "acp-turn",
                            "update": {
                                "sessionUpdate": "user_message_chunk",
                                "messageId": "echo-1",
                                "content": { "type": "text", "text": "Run edit" }
                            }
                        }
                    })
                    .to_string(),
                );
                rt_for_peer.on_line(
                    &json!({
                        "jsonrpc": "2.0",
                        "method": "session/update",
                        "params": {
                            "sessionId": "acp-turn",
                            "update": {
                                "sessionUpdate": "tool_call",
                                "toolCallId": "w-stall",
                                "kind": "edit",
                                "status": "inProgress"
                            }
                        }
                    })
                    .to_string(),
                );
            }
        });

        let started = Instant::now();
        let reply = runtime.prompt("exec-turn", "Run edit");
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "watchdog must unblock 600s session/prompt wait"
        );
        assert!(!reply.ok);
        assert_eq!(
            reply.reason.as_deref(),
            Some("grok_not_honoring_permissions")
        );
        let snap = &runtime.threads()[0];
        assert_eq!(snap.status, "interrupted");
        assert_eq!(snap.messages.len(), 1);
        assert_eq!(snap.messages[0].text, "Run edit");
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    #[test]
    fn drop_in_option_and_context_commands_are_auto_registered_by_build_script() {
        for cmd in ["acp_set_option", "acp_context_status"] {
            assert!(
                commands::is_registered(cmd),
                "{cmd} must be registered in commands_gen"
            );
        }
    }

    #[test]
    fn parse_session_config_options_preserves_bracketed_slugs_and_synthesizes_mode() {
        let cursor_created = json!({
            "sessionId": "acp-cur-1",
            "modes": {
                "currentModeId": "agent",
                "availableModes": [
                    { "id": "agent", "name": "Agent" },
                    { "id": "plan", "name": "Plan" }
                ]
            },
            "configOptions": [{
                "id": "model",
                "name": "Model",
                "category": "model",
                "type": "select",
                "currentValue": "default[]",
                "options": [
                    { "value": "default[]", "name": "Auto" },
                    { "value": "composer-2.5[fast=true]", "name": "composer-2.5" }
                ]
            }]
        });
        let options = parse_session_config_options(&cursor_created);
        assert_eq!(options.len(), 2);
        let model = options.iter().find(|o| o.id == "model").expect("model opt");
        assert_eq!(model.current_value.as_deref(), Some("default[]"));
        assert!(model
            .options
            .iter()
            .any(|c| c.id == "composer-2.5[fast=true]"));
        let mode = options.iter().find(|o| o.id == "mode").expect("mode opt");
        assert_eq!(mode.current_value.as_deref(), Some("agent"));
        assert_eq!(mode.options.len(), 2);

        assert!(config_option_value_ok("composer-2.5[fast=true]"));
        assert!(config_option_value_ok(
            "grok-4.7[context=256k,reasoning_effort=high,fast=true]"
        ));
        assert!(!config_option_value_ok(""));
        assert!(!config_option_value_ok("has space"));
        assert!(!config_option_value_ok("--always-approve"));
        assert!(!config_option_value_ok("line1\nline2"));
        assert!(!config_option_value_ok(&"a".repeat(121)));
    }

    #[cfg(unix)]
    #[test]
    fn set_option_validates_dispatches_mode_and_config_option_and_handles_updates() {
        let runtime = AcpRuntime::new();
        let seeded_options = vec![
            ConfigOptionDto {
                id: "model".into(),
                label: "Model".into(),
                category: "model".into(),
                kind: "select".into(),
                current_value: Some("default[]".into()),
                options: vec![
                    ConfigOptionChoiceDto {
                        id: "default[]".into(),
                        label: "Auto".into(),
                        description: None,
                    },
                    ConfigOptionChoiceDto {
                        id: "composer-2.5[fast=true]".into(),
                        label: "composer-2.5".into(),
                        description: None,
                    },
                ],
            },
            ConfigOptionDto {
                id: "mode".into(),
                label: "Mode".into(),
                category: "mode".into(),
                kind: "select".into(),
                current_value: Some("agent".into()),
                options: vec![
                    ConfigOptionChoiceDto {
                        id: "agent".into(),
                        label: "Agent".into(),
                        description: None,
                    },
                    ConfigOptionChoiceDto {
                        id: "plan".into(),
                        label: "Plan".into(),
                        description: None,
                    },
                ],
            },
        ];
        runtime.shared.threads.lock().expect("threads").push(Thread {
            execution_id: "exec-opt".into(),
            acp_session_id: "acp-opt".into(),
            harness: "cursor-agent".into(),
            title: "Option test".into(),
            status: "waiting".into(),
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
            config_options: seeded_options,
            uses_modes: true,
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

        // Closed refusal tokens before RPC dispatch.
        assert_eq!(
            runtime
                .set_option("exec-opt", "model", "--dangerously-skip")
                .reason
                .as_deref(),
            Some("invalid_input")
        );
        assert_eq!(
            runtime
                .set_option("exec-opt", "model", "bad value")
                .reason
                .as_deref(),
            Some("invalid_input")
        );
        assert_eq!(
            runtime
                .set_option("no-such-thread", "model", "composer-2.5[fast=true]")
                .reason
                .as_deref(),
            Some("unknown_thread")
        );
        assert_eq!(
            runtime
                .set_option("exec-opt", "model", "unadvertised-model")
                .reason
                .as_deref(),
            Some("model_rejected")
        );
        assert_eq!(
            runtime
                .set_option("exec-opt", "unknown_opt", "x")
                .reason
                .as_deref(),
            Some("model_rejected")
        );

        let reader = attach_echo_pipe(&runtime);
        let captured = Arc::new(Mutex::new(Vec::<Value>::new()));
        let captured_clone = Arc::clone(&captured);
        let rt_for_peer = Arc::clone(&runtime);
        std::thread::spawn(move || {
            let mut reader = reader;
            loop {
                let mut line = String::new();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let Ok(req) = serde_json::from_str::<Value>(&line) else {
                            continue;
                        };
                        captured_clone.lock().expect("captured").push(req.clone());
                        let id = req.get("id").cloned().unwrap_or(json!(1));
                        let method = req.get("method").and_then(Value::as_str).unwrap_or("");
                        let result = match method {
                            "session/set_config_option" => json!({ "configOptions": [] }),
                            "session/set_mode" => json!({}),
                            _ => json!({}),
                        };
                        rt_for_peer.on_line(
                            &json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string(),
                        );
                    }
                }
            }
        });

        let model_reply = runtime.set_option("exec-opt", "model", "composer-2.5[fast=true]");
        assert!(model_reply.ok, "set_option model failed: {model_reply:?}");
        let mode_reply = runtime.set_option("exec-opt", "mode", "plan");
        assert!(mode_reply.ok, "set_option mode failed: {mode_reply:?}");

        let snap = &runtime.threads()[0];
        assert_eq!(
            snap.config_options
                .iter()
                .find(|o| o.id == "model")
                .and_then(|o| o.current_value.as_deref()),
            Some("composer-2.5[fast=true]")
        );
        assert_eq!(
            snap.config_options
                .iter()
                .find(|o| o.id == "mode")
                .and_then(|o| o.current_value.as_deref()),
            Some("plan")
        );

        // Server-initiated config_option_update updates state & emits config_options.
        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "acp-opt",
                    "update": {
                        "sessionUpdate": "config_option_update",
                        "configId": "model",
                        "currentValue": "default[]"
                    }
                }
            })
            .to_string(),
        );
        assert_eq!(
            runtime.threads()[0]
                .config_options
                .iter()
                .find(|o| o.id == "model")
                .and_then(|o| o.current_value.as_deref()),
            Some("default[]")
        );

        let rpcs = captured.lock().expect("captured").clone();
        assert_eq!(rpcs.len(), 2);
        assert_eq!(rpcs[0]["method"], "session/set_config_option");
        assert_eq!(rpcs[0]["params"]["configId"], "model");
        assert_eq!(rpcs[0]["params"]["value"], "composer-2.5[fast=true]");
        assert_eq!(rpcs[1]["method"], "session/set_mode");
        assert_eq!(rpcs[1]["params"]["modeId"], "plan");

        let emitted = runtime
            .shared
            .emitted_for_test
            .lock()
            .expect("emitted")
            .clone();
        let cfg_emits: Vec<&Value> = emitted
            .iter()
            .filter(|e| e["kind"] == "config_options" && e["executionId"] == "exec-opt")
            .collect();
        assert_eq!(cfg_emits.len(), 3);
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    #[cfg(unix)]
    #[test]
    fn first_prompt_attaches_k5_context_only_once_keeps_thread_messages_clean_and_fails_closed() {
        use super::context_bridge::test_support::spawn_mock_start_context_endpoint;

        let ok_body = json!({
            "contractVersion": "nous_local_host/v1",
            "status": "admitted",
            "intent": {
                "schemaVersion": "2",
                "projectId": "nous",
                "sessionId": "acp.sess.k5",
                "executionId": "exec.k5.ok",
                "taskId": "task.k5.1",
                "hostCapsuleDigest": "a".repeat(64),
                "taskContext": {
                    "contractVersion": "context_mandatory_task_projection/v1",
                    "watermark": "55",
                    "compiled": {
                        "contractVersion": "context_task/v1",
                        "purpose": "task",
                        "projectId": "nous",
                        "taskId": "task.k5.1",
                        "capsuleId": "desktop.capsule.k5",
                        "capsuleGeneration": 1,
                        "capsuleDigest": "d".repeat(64),
                        "dependencyDigest": "b".repeat(64),
                        "records": [{
                            "projectId": "nous",
                            "recordId": "task.k5.1",
                            "version": 1,
                            "digest": "1".repeat(64),
                            "priority": "P0",
                            "authorityClass": "lifecycle_state",
                            "inclusionReasons": ["active_task"],
                            "state": "current"
                        }]
                    }
                }
            }
        })
        .to_string();
        let mock_ok = spawn_mock_start_context_endpoint("tok-mod", ok_body, Duration::ZERO);

        let runtime = AcpRuntime::new();
        runtime.shared.meta.lock().expect("meta").session_token = "acp.sess.k5".into();
        *runtime
            .shared
            .admission_endpoint_for_test
            .lock()
            .expect("endpoint") = Some(mock_ok.endpoint_path.clone());
        runtime.shared.threads.lock().expect("threads").push(Thread {
            execution_id: "exec.k5.ok".into(),
            acp_session_id: "acp.k5.ok".into(),
            harness: "cursor-agent".into(),
            title: "New thread".into(),
            status: "waiting".into(),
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

        let reader = attach_echo_pipe(&runtime);
        let sent_prompts = Arc::new(Mutex::new(Vec::<Vec<Value>>::new()));
        let sent_clone = Arc::clone(&sent_prompts);
        let rt_for_peer = Arc::clone(&runtime);
        std::thread::spawn(move || {
            let mut reader = reader;
            loop {
                let mut line = String::new();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let Ok(req) = serde_json::from_str::<Value>(&line) else {
                            continue;
                        };
                        if req.get("method").and_then(Value::as_str) == Some("session/prompt") {
                            let blocks = req
                                .pointer("/params/prompt")
                                .and_then(Value::as_array)
                                .cloned()
                                .unwrap_or_default();
                            sent_clone.lock().expect("sent").push(blocks);
                            // Simulate a harness echoing the K5 context prefix back via user_message_chunk,
                            // then answering the prompt normally.
                            rt_for_peer.on_line(
                                &json!({
                                    "jsonrpc": "2.0",
                                    "method": "session/update",
                                    "params": {
                                        "sessionId": "acp.k5.ok",
                                        "update": {
                                            "sessionUpdate": "user_message_chunk",
                                            "content": {
                                                "type": "text",
                                                "text": "[Nous K5 Task Context v1]\nechoed block\n[/Nous K5 Task Context]"
                                            }
                                        }
                                    }
                                })
                                .to_string(),
                            );
                            rt_for_peer.on_line(
                                &json!({
                                    "jsonrpc": "2.0",
                                    "method": "session/update",
                                    "params": {
                                        "sessionId": "acp.k5.ok",
                                        "update": {
                                            "sessionUpdate": "agent_message_chunk",
                                            "content": { "type": "text", "text": "Ack." }
                                        }
                                    }
                                })
                                .to_string(),
                            );
                            let id = req.get("id").cloned().unwrap_or(json!(1));
                            rt_for_peer.on_line(
                                &json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "result": { "stopReason": "end_turn" }
                                })
                                .to_string(),
                            );
                        }
                    }
                }
            }
        });

        // First prompt: fetches K5 once, prepends K5 block, emits context_status(k5Attached: true).
        let r1 = runtime.prompt("exec.k5.ok", "First question");
        assert!(r1.ok, "first prompt failed: {r1:?}");
        // Second prompt on the same thread: skips K5 pickup and sends only user text.
        let r2 = runtime.prompt("exec.k5.ok", "Follow-up question");
        assert!(r2.ok, "second prompt failed: {r2:?}");

        assert_eq!(
            mock_ok.requests.load(std::sync::atomic::Ordering::Relaxed),
            1,
            "start-context must be fetched only once on first prompt"
        );
        assert_eq!(
            mock_ok.seen_paths.lock().expect("seen_paths").as_slice(),
            &["GET /api/host-control/start-context?executionId=exec.k5.ok HTTP/1.1"]
        );
        let prompts = sent_prompts.lock().expect("sent").clone();
        assert_eq!(prompts.len(), 2);
        assert_eq!(prompts[0].len(), 2);
        assert!(prompts[0][0]["text"]
            .as_str()
            .unwrap_or("")
            .starts_with("[Nous K5 Task Context v1]"));
        assert_eq!(prompts[0][1]["text"], "First question");
        assert_eq!(prompts[1].len(), 1);
        assert_eq!(prompts[1][0]["text"], "Follow-up question");

        let status = runtime.context_status(Some("exec.k5.ok"));
        assert!(status.k5_attached);
        assert_eq!(status.capsule_id.as_deref(), Some("desktop.capsule.k5"));

        // Neither stored thread.messages nor emitted message events expose K5 context text.
        let snap = runtime
            .threads()
            .into_iter()
            .find(|t| t.execution_id == "exec.k5.ok")
            .expect("ok thread");
        assert_eq!(snap.messages.len(), 4);
        assert_eq!(snap.messages[0].text, "First question");
        assert_eq!(snap.messages[2].text, "Follow-up question");
        assert!(snap
            .messages
            .iter()
            .all(|m| !m.text.contains("[Nous K5 Task Context v1]")));
        let emitted = runtime
            .shared
            .emitted_for_test
            .lock()
            .expect("emitted")
            .clone();
        assert!(emitted.iter().any(|e| {
            e["executionId"] == "exec.k5.ok"
                && e["kind"] == "context_status"
                && e["k5Attached"] == true
                && e["capsuleId"] == "desktop.capsule.k5"
        }));
        assert!(emitted
            .iter()
            .filter(|e| e["kind"] == "message")
            .all(|e| !e["text"]
                .as_str()
                .unwrap_or("")
                .contains("[Nous K5 Task Context v1]")));

        // Refused/unavailable start-context fails closed cleanly without blocking prompt delivery.
        let refused_body = json!({
            "contractVersion": "nous_local_host/v1",
            "status": "refused",
            "reason": "context_incomplete"
        })
        .to_string();
        let mock_ref = spawn_mock_start_context_endpoint("tok-ref", refused_body, Duration::ZERO);
        *runtime
            .shared
            .admission_endpoint_for_test
            .lock()
            .expect("endpoint") = Some(mock_ref.endpoint_path.clone());
        runtime.shared.threads.lock().expect("threads").push(Thread {
            execution_id: "exec.k5.ref".into(),
            acp_session_id: "acp.k5.ok".into(),
            harness: "cursor-agent".into(),
            title: "New thread".into(),
            status: "waiting".into(),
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
        let r_ref = runtime.prompt("exec.k5.ref", "Run without K5");
        assert!(r_ref.ok, "prompt must proceed fail-closed on refused K5");
        let ref_status = runtime.context_status(Some("exec.k5.ref"));
        assert!(!ref_status.k5_attached);
        assert!(ref_status.capsule_id.is_none());
        let prompts_after_ref = sent_prompts.lock().expect("sent").clone();
        assert_eq!(prompts_after_ref.len(), 3);
        assert_eq!(prompts_after_ref[2].len(), 1);
        assert_eq!(prompts_after_ref[2][0]["text"], "Run without K5");

        assert!(runtime.shutdown(Duration::from_secs(2)));
    }
    fn replay_activities(runtime: &AcpRuntime) -> Vec<String> {
        runtime
            .shared
            .recorded_for_test
            .lock()
            .expect("recorded")
            .iter()
            .filter_map(|row| {
                row.get("activity")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .filter(|activity| {
                matches!(
                    activity.as_str(),
                    "tool_completed" | "file_changed" | "plan_updated"
                )
            })
            .collect()
    }

    #[test]
    fn replay_meta_rehydrates_cursor_thread_without_durable_records() {
        let runtime = AcpRuntime::new();
        runtime
            .shared
            .threads
            .lock()
            .expect("threads")
            .push(Thread {
                execution_id: "exec-meta".into(),
                acp_session_id: "acp-meta".into(),
                harness: "cursor-agent".into(),
                title: "Replay".into(),
                status: "waiting".into(),
                messages: Vec::new(),
                tools: vec![ToolRow {
                    id: "edit-1".into(),
                    name: "edit".into(),
                    category: "write".into(),
                    title: "Edit README.md".into(),
                    status: "running".into(),
                    target: "README.md".into(),
                    diff: String::new(),
                    sha: String::new(),
                }],
                plan: vec![PlanRow {
                    title: "Old step".into(),
                    status: "pending".into(),
                }],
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
        runtime.apply_update(
            "acp-meta",
            &json!({
                "sessionUpdate": "tool_call_update",
                "toolCallId": "edit-1",
                "kind": "edit",
                "title": "Edit README.md",
                "status": "completed",
                "locations": [{ "path": "README.md" }],
                "_meta": { "isReplay": true }
            }),
        );
        runtime.apply_update(
            "acp-meta",
            &json!({
                "sessionUpdate": "plan",
                "entries": [{ "content": "Read README.md", "status": "completed" }],
                "_meta": { "replay": true }
            }),
        );
        let snap = &runtime.threads()[0];
        assert_eq!(snap.tools.len(), 1);
        assert_eq!(snap.tools[0].status, "completed");
        assert_eq!(snap.plan.len(), 1);
        assert_eq!(snap.plan[0].title, "Read README.md");
        assert!(replay_activities(&runtime).is_empty());

        runtime.apply_update(
            "acp-meta",
            &json!({
                "sessionUpdate": "tool_call_update",
                "toolCallId": "edit-2",
                "kind": "edit",
                "title": "Edit README.md",
                "status": "completed",
                "locations": [{ "path": "README.md" }]
            }),
        );
        let after = replay_activities(&runtime);
        assert!(after.iter().any(|activity| activity == "tool_completed"));
        assert!(after.iter().any(|activity| activity == "file_changed"));
        assert_eq!(runtime.threads()[0].tools.len(), 2);

        {
            let mut threads = runtime.shared.threads.lock().expect("threads");
            threads[0].loading_session = true;
        }
        let before_idle = replay_activities(&runtime).len();
        runtime.apply_update(
            "acp-meta",
            &json!({
                "sessionUpdate": "tool_call_update",
                "toolCallId": "edit-3",
                "kind": "edit",
                "title": "Edit README.md",
                "status": "completed",
                "locations": [{ "path": "README.md" }]
            }),
        );
        assert_eq!(replay_activities(&runtime).len(), before_idle);
        assert!(runtime.shared.threads.lock().expect("threads")[0].loading_session);
        runtime.apply_update(
            "acp-meta",
            &json!({
                "sessionUpdate": "state_update",
                "state": "idle"
            }),
        );
        assert!(
            runtime.shared.threads.lock().expect("threads")[0].loading_session,
            "historical idle must not close the session/load window"
        );
        runtime.apply_update(
            "acp-meta",
            &json!({
                "sessionUpdate": "plan",
                "entries": [{ "content": "Still replaying", "status": "pending" }]
            }),
        );
        assert_eq!(replay_activities(&runtime).len(), before_idle);
        runtime.apply_update(
            "acp-meta",
            &json!({
                "_meta": { "t3SessionLoadReady": "replay_idle" }
            }),
        );
        assert!(!runtime.shared.threads.lock().expect("threads")[0].loading_session);
        runtime.apply_update(
            "acp-meta",
            &json!({
                "sessionUpdate": "plan",
                "entries": [{ "content": "After idle", "status": "pending" }]
            }),
        );
        assert!(replay_activities(&runtime)
            .iter()
            .any(|activity| activity == "plan_updated"));
    }

    #[cfg(unix)]
    #[test]
    fn session_load_replay_skips_records_until_the_load_window_closes() {
        let runtime = AcpRuntime::new();
        {
            let mut meta = runtime.shared.meta.lock().expect("meta");
            meta.ready = true;
            meta.harness = "cursor-agent".into();
        }
        runtime
            .shared
            .threads
            .lock()
            .expect("threads")
            .push(Thread {
                execution_id: "exec-replay".into(),
                acp_session_id: "acp-replay".into(),
                harness: "cursor-agent".into(),
                title: "Resume".into(),
                status: "waiting".into(),
                messages: vec![
                    Message {
                        role: "user".into(),
                        text: "old-user".into(),
                        message_id: None,
                    },
                    Message {
                        role: "agent".into(),
                        text: "old-agent".into(),
                        message_id: None,
                    },
                ],
                tools: vec![ToolRow {
                    id: "edit-1".into(),
                    name: "edit".into(),
                    category: "write".into(),
                    title: "Edit README.md".into(),
                    status: "running".into(),
                    target: "README.md".into(),
                    diff: String::new(),
                    sha: String::new(),
                }],
                plan: vec![PlanRow {
                    title: "Old step".into(),
                    status: "pending".into(),
                }],
                files: Vec::new(),
                opened_files: Vec::new(),
                edited_files: Vec::new(),
                base_sha: None,
                head_sha: None,
                thinking_active: false,
                thinking_ms: 0,
                thinking_started_at: None,
                config_options: Vec::new(),
                uses_modes: true,
                first_prompt_dispatched: true,
                k5_attached: false,
                k5_capsule_id: None,
                usage: String::new(),
                agent_bytes: 99,
                pending_stop_reason: None,
                queued_prompts: 0,
                unconsumed_user_prompt: None,
                consumed_prompt_message_id: None,
                active_prompt_rpc_id: None,
                watchdog_tripped: false,
                loading_session: false,
            });

        let mut reader = attach_echo_pipe(&runtime);
        let peer_runtime = Arc::clone(&runtime);
        let peer = std::thread::spawn(move || {
            let mut line = String::new();
            reader.read_line(&mut line).expect("read session/load");
            let request: Value = serde_json::from_str(&line).expect("parse session/load");
            assert_eq!(request["method"], "session/load");
            peer_runtime.on_line(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "acp-replay",
                        "update": {
                            "sessionUpdate": "user_message_chunk",
                            "content": { "type": "text", "text": "hello" }
                        }
                    }
                })
                .to_string(),
            );
            peer_runtime.on_line(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "acp-replay",
                        "update": {
                            "sessionUpdate": "agent_message_chunk",
                            "content": { "type": "text", "text": "world" }
                        }
                    }
                })
                .to_string(),
            );
            let replay_tool = json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "acp-replay",
                    "update": {
                        "sessionUpdate": "tool_call_update",
                        "toolCallId": "edit-1",
                        "kind": "edit",
                        "title": "Edit README.md",
                        "status": "completed",
                        "locations": [{ "path": "README.md" }],
                        "_meta": { "isReplay": true }
                    }
                }
            });
            peer_runtime.on_line(&replay_tool.to_string());
            peer_runtime.on_line(&replay_tool.to_string());
            peer_runtime.on_line(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "acp-replay",
                        "update": { "sessionUpdate": "state_update", "state": "idle" }
                    }
                })
                .to_string(),
            );
            assert!(
                peer_runtime.shared.threads.lock().expect("threads")[0].loading_session,
                "turn-1 idle must leave the load window open"
            );
            peer_runtime.on_line(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "acp-replay",
                        "update": {
                            "sessionUpdate": "tool_call_update",
                            "toolCallId": "edit-2",
                            "kind": "edit",
                            "title": "Edit README.md",
                            "status": "completed",
                            "locations": [{ "path": "README.md" }]
                        }
                    }
                })
                .to_string(),
            );
            peer_runtime.on_line(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "acp-replay",
                        "update": {
                            "sessionUpdate": "plan",
                            "entries": [
                                { "content": "Read README.md", "status": "completed" },
                                { "content": "Leave the file", "status": "pending" }
                            ],
                            "_meta": { "replay": true }
                        }
                    }
                })
                .to_string(),
            );
            assert!(
                replay_activities(&peer_runtime).is_empty(),
                "replay window must not record tool, file, or plan activity"
            );
            let snap = &peer_runtime.threads()[0];
            assert_eq!(snap.tools.len(), 2);
            assert_eq!(snap.tools[0].status, "completed");
            assert_eq!(snap.tools[1].id, "edit-2");
            assert_eq!(snap.plan.len(), 2);
            assert!(!snap.plan.iter().any(|step| step.title == "Old step"));
            assert_eq!(snap.messages.len(), 2);
            assert_eq!(snap.messages[0].text, "hello");
            assert_eq!(snap.messages[1].text, "world");
            assert!(!snap.messages.iter().any(|message| message.text == "old-user"));
            {
                let threads = peer_runtime.shared.threads.lock().expect("threads");
                assert_eq!(threads[0].agent_bytes, "world".len());
                assert!(threads[0].loading_session);
            }
            peer_runtime.on_line(
                &json!({
                    "jsonrpc": "2.0",
                    "id": request["id"],
                    "result": { "sessionId": "acp-replay" }
                })
                .to_string(),
            );
        });

        let reply = runtime.resume("exec-replay");
        peer.join().expect("mock acp peer");
        assert!(reply.ok, "{reply:?}");
        assert_eq!(reply.status.as_deref(), Some("waiting"));
        assert!(!runtime.shared.threads.lock().expect("threads")[0].loading_session);
        assert!(replay_activities(&runtime).is_empty());
        assert!(runtime
            .shared
            .recorded_for_test
            .lock()
            .expect("recorded")
            .iter()
            .any(|row| row["activity"] == "session_resumed"));

        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "acp-replay",
                    "update": {
                        "sessionUpdate": "tool_call_update",
                        "toolCallId": "edit-3",
                        "kind": "edit",
                        "title": "Edit README.md",
                        "status": "completed",
                        "locations": [{ "path": "README.md" }]
                    }
                }
            })
            .to_string(),
        );
        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "acp-replay",
                    "update": {
                        "sessionUpdate": "plan",
                        "entries": [{ "content": "Live plan", "status": "pending" }]
                    }
                }
            })
            .to_string(),
        );
        let after = replay_activities(&runtime);
        assert_eq!(
            after
                .iter()
                .filter(|activity| activity.as_str() == "tool_completed")
                .count(),
            1
        );
        assert_eq!(
            after
                .iter()
                .filter(|activity| activity.as_str() == "file_changed")
                .count(),
            1
        );
        assert_eq!(
            after
                .iter()
                .filter(|activity| activity.as_str() == "plan_updated")
                .count(),
            1
        );
        assert_eq!(runtime.threads()[0].tools.len(), 3);
        assert_eq!(runtime.threads()[0].messages.len(), 2);
        assert_eq!(runtime.threads()[0].messages[0].text, "hello");
        assert_eq!(runtime.threads()[0].messages[1].text, "world");
        assert_eq!(
            runtime.shared.threads.lock().expect("threads")[0].agent_bytes,
            "world".len()
        );
        assert_eq!(runtime.threads()[0].plan[0].title, "Live plan");
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    fn push_cursor_thread(
        runtime: &Arc<AcpRuntime>,
        execution_id: &str,
        session_id: &str,
        status: &str,
    ) {
        runtime
            .shared
            .threads
            .lock()
            .expect("threads")
            .push(Thread {
                execution_id: execution_id.into(),
                acp_session_id: session_id.into(),
                harness: "cursor-agent".into(),
                title: "Resume".into(),
                status: status.into(),
                messages: vec![Message {
                    role: "user".into(),
                    text: "keep-me".into(),
                    message_id: None,
                }],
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
                first_prompt_dispatched: true,
                k5_attached: false,
                k5_capsule_id: None,
                usage: String::new(),
                agent_bytes: 7,
                pending_stop_reason: None,
                queued_prompts: 0,
                unconsumed_user_prompt: None,
                consumed_prompt_message_id: None,
                active_prompt_rpc_id: None,
                watchdog_tripped: false,
                loading_session: false,
            });
    }

    fn mark_cursor_ready(runtime: &AcpRuntime) {
        let mut meta = runtime.shared.meta.lock().expect("meta");
        meta.ready = true;
        meta.harness = "cursor-agent".into();
    }

    #[test]
    fn prompt_and_resume_refuse_when_the_other_holds_the_turn() {
        let runtime = AcpRuntime::new();
        mark_cursor_ready(&runtime);
        push_cursor_thread(&runtime, "exec-busy", "acp-busy", "running");

        let resumed = runtime.resume("exec-busy");
        assert_eq!(resumed.reason.as_deref(), Some("busy"));
        {
            let threads = runtime.shared.threads.lock().expect("threads");
            assert_eq!(threads[0].status, "running");
            assert!(!threads[0].loading_session);
            assert_eq!(threads[0].messages[0].text, "keep-me");
            assert_eq!(threads[0].agent_bytes, 7);
        }

        {
            let mut threads = runtime.shared.threads.lock().expect("threads");
            threads[0].status = "waiting".into();
            threads[0].loading_session = true;
        }
        let prompted = runtime.prompt("exec-busy", "do not send");
        assert_eq!(prompted.reason.as_deref(), Some("busy"));
        {
            let threads = runtime.shared.threads.lock().expect("threads");
            assert_eq!(threads[0].status, "waiting");
            assert!(threads[0].loading_session);
            assert_eq!(threads[0].messages.len(), 1);
            assert_eq!(threads[0].messages[0].text, "keep-me");
        }

        let resumed_again = runtime.resume("exec-busy");
        assert_eq!(resumed_again.reason.as_deref(), Some("busy"));
        assert!(runtime.shared.threads.lock().expect("threads")[0].loading_session);
    }

    #[cfg(unix)]
    fn resume_failure_restores_transcript_and_later_records(
        runtime: &Arc<AcpRuntime>,
        peer: impl FnOnce(&Arc<AcpRuntime>, Value) + Send + 'static,
    ) {
        let mut reader = attach_echo_pipe(runtime);
        let peer_runtime = Arc::clone(runtime);
        let handle = std::thread::spawn(move || {
            let mut line = String::new();
            reader.read_line(&mut line).expect("read session/load");
            let request: Value = serde_json::from_str(&line).expect("parse session/load");
            peer(&peer_runtime, request);
        });
        let started = Instant::now();
        let reply = runtime.resume("exec-fail");
        handle.join().expect("mock acp peer");
        assert!(!reply.ok);
        assert_eq!(reply.reason.as_deref(), Some("resume_unavailable"));
        assert!(started.elapsed() < Duration::from_secs(2));
        {
            let threads = runtime.shared.threads.lock().expect("threads");
            assert!(!threads[0].loading_session);
            assert_eq!(threads[0].messages.len(), 1);
            assert_eq!(threads[0].messages[0].text, "keep-me");
            assert_eq!(threads[0].agent_bytes, 7);
        }
        runtime.on_line(
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "acp-fail",
                    "update": {
                        "sessionUpdate": "tool_call_update",
                        "toolCallId": "edit-live",
                        "kind": "edit",
                        "title": "Edit README.md",
                        "status": "completed",
                        "locations": [{ "path": "README.md" }]
                    }
                }
            })
            .to_string(),
        );
        assert!(replay_activities(runtime)
            .iter()
            .any(|activity| activity == "tool_completed"));
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    #[cfg(unix)]
    #[test]
    fn session_load_error_clears_the_replay_window() {
        let runtime = AcpRuntime::new();
        mark_cursor_ready(&runtime);
        push_cursor_thread(&runtime, "exec-fail", "acp-fail", "waiting");
        resume_failure_restores_transcript_and_later_records(&runtime, |peer, request| {
            peer.on_line(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "acp-fail",
                        "update": {
                            "sessionUpdate": "user_message_chunk",
                            "content": { "type": "text", "text": "replayed" }
                        }
                    }
                })
                .to_string(),
            );
            peer.on_line(
                &json!({
                    "jsonrpc": "2.0",
                    "id": request["id"],
                    "error": { "code": -32000, "message": "no such session" }
                })
                .to_string(),
            );
        });
    }

    #[cfg(unix)]
    #[test]
    fn session_load_timeout_clears_the_replay_window() {
        let runtime = AcpRuntime::new();
        mark_cursor_ready(&runtime);
        *runtime
            .shared
            .session_load_timeout
            .lock()
            .expect("timeout") = Duration::from_millis(80);
        push_cursor_thread(&runtime, "exec-fail", "acp-fail", "waiting");
        resume_failure_restores_transcript_and_later_records(&runtime, |_peer, _request| {});
    }
}
