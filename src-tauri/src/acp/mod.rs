//! ACP desk for a local coding CLI.
//!
//! Speaks the Agent Client Protocol over stdio to one allowlisted binary:
//! - `NOUS_HARNESS=grok-build` (default) runs `grok agent stdio`.
//! - `NOUS_HARNESS=cursor-agent` runs `cursor-agent acp`.
//! - `NOUS_HARNESS=agy` runs `agy acp`.
//!
//! `claude-code` is not driven here.
//!
//! Live text stays in this process and is emitted to the operator window.
//! PostgreSQL receives only the bounded activity the TypeScript mapper accepts.

pub mod commands;
pub(crate) mod harnesses;
pub(crate) mod protocol;
pub mod stderr_ring;

use crate::endpoint::LocalAdmissionAuthority;
use harnesses::cursor::cursor_model_from_env;
use harnesses::{driver_named, initial_kind, AuthChoice, ALL_HARNESSES};
use protocol::{
    classify_tool_category, clip, push_message, relative_location, tool_diff, tool_sha,
    tool_target, TEXT_LIMIT,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use stderr_ring::{pump_stderr, StderrRing};
use tauri::{AppHandle, Emitter};

const OPERATOR: &str = crate::ipc::OPERATOR_WINDOW_LABEL;
const PROMPT_LIMIT: usize = 4_000;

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
    pub(in crate::acp) usage: String,
    pub(in crate::acp) agent_bytes: usize,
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
                    harness,
                    model: cursor_model_from_env(),
                    models: Vec::new(),
                    ready: false,
                    reason: None,
                    session_token: String::new(),
                    cwd: harness_cwd(),
                }),
                app: Mutex::new(None),
            },
        })
    }

    pub fn bind_app(self: &Arc<Self>, app: AppHandle) {
        *self.shared.app.lock().expect("acp app") = Some(app);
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
        let outcome = driver.post_create_session(
            &acp_session_id,
            &created,
            &model,
            &mut |method, params, timeout| self.request(method, params, timeout),
        );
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
                usage: String::new(),
                agent_bytes: 0,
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
        AcpReply::success(Some(execution_id), &harness, "waiting")
    }

    pub fn prompt(self: &Arc<Self>, execution_id: &str, text: &str) -> AcpReply {
        if !usable_id(execution_id) || text.trim().is_empty() || text.len() > PROMPT_LIMIT {
            return AcpReply::failure("invalid_input");
        }
        let (acp_session_id, thread_harness) = {
            let mut threads = self.shared.threads.lock().expect("acp threads");
            let Some(thread) = threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            else {
                return AcpReply::failure("unknown_thread");
            };
            if thread.status == "running" {
                return AcpReply::failure("busy");
            }
            thread.status = "running".into();
            let title = text.trim().chars().take(48).collect::<String>();
            if thread.title == "New thread" {
                thread.title = title;
            }
            push_message(&mut thread.messages, "user", text.trim());
            (thread.acp_session_id.clone(), thread.harness.clone())
        };
        self.emit(json!({
            "executionId": execution_id,
            "kind": "message",
            "role": "user",
            "text": text.trim(),
            "status": "running",
        }));
        let result = self.request(
            "session/prompt",
            json!({
                "sessionId": acp_session_id,
                "prompt": [{ "type": "text", "text": text.trim() }],
            }),
            Duration::from_secs(600),
        );
        let (status, outcome, activity) = match &result {
            Ok(value) => {
                let stop = value
                    .get("stopReason")
                    .and_then(|item| item.as_str())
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

    pub fn resume(self: &Arc<Self>, execution_id: &str) -> AcpReply {
        if let Err(reason) = self.ensure() {
            return AcpReply::failure(&reason);
        }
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
        let cwd = self.shared.meta.lock().expect("acp meta").cwd.clone();
        if self
            .request(
                "session/load",
                json!({ "sessionId": acp_session_id, "cwd": cwd, "mcpServers": [] }),
                Duration::from_secs(30),
            )
            .is_err()
        {
            return AcpReply::failure("resume_unavailable");
        }
        {
            let mut threads = self.shared.threads.lock().expect("acp threads");
            if let Some(thread) = threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            {
                thread.status = "waiting".into();
            }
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
        std::thread::spawn(move || pump_stderr(stderr, stderr_ring));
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
        let mut child = self.shared.child.lock().expect("acp child").take();
        reap_child(&mut child, deadline)
    }

    fn fail(&self, reason: &str) {
        {
            let mut meta = self.shared.meta.lock().expect("acp meta");
            meta.ready = false;
            meta.reason = Some(reason.to_string());
        }
        self.stop_child(Duration::from_secs(2));
    }

    pub(in crate::acp) fn apply_update(&self, session_id: &str, update: &Value) {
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
        match kind {
            "agent_message_chunk" | "agent_thought_chunk" => {
                let text = update
                    .pointer("/content/text")
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if text.is_empty() {
                    return;
                }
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
                push_message(&mut thread.messages, role, text);
                if role == "agent" {
                    thread.agent_bytes = thread.agent_bytes.saturating_add(text.len());
                }
                let payload = json!({
                    "executionId": execution_id,
                    "kind": "message",
                    "role": role,
                    "text": text.chars().take(TEXT_LIMIT).collect::<String>(),
                    "status": thread.status,
                });
                drop(threads);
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
                self.emit(payload);
                if status == "completed" || status == "failed" {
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
            _ => {}
        }
    }

    pub(in crate::acp) fn record(&self, execution_id: &str, activity: &str, mut body: Value) {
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
        let observation_id = uuid::Uuid::new_v4().simple().to_string();
        if let Some(object) = body.as_object_mut() {
            object.insert("executionId".into(), json!(execution_id));
            object.insert("activity".into(), json!(activity));
            object.insert("observationId".into(), json!(observation_id));
        }
        let Ok(text) = serde_json::to_string(&body) else {
            return;
        };
        let _ = LocalAdmissionAuthority::default().post_acp_activity(&token, &text);
    }

    pub(in crate::acp) fn emit(&self, payload: Value) {
        let app = self.shared.app.lock().expect("acp app");
        if let Some(app) = app.as_ref() {
            let _ = app.emit_to(OPERATOR, "nous://acp", payload);
        }
    }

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

#[cfg(test)]
mod tests {
    use super::harnesses::cursor::{accept_model, read_model_options};
    use super::harnesses::choose_auth_method;
    use super::protocol::{path_in_workspace, permission_result, relative_location, tool_diff, tool_sha};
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
        let inside = json!({ "options": [{ "optionId": "allow" }, { "optionId": "reject" }], "path": "README.md" });
        assert_eq!(permission_result(&inside, cwd).1, "allowed");
        let outside = json!({ "options": [{ "optionId": "allow" }, { "optionId": "reject" }], "path": "/etc/passwd" });
        assert_eq!(permission_result(&outside, cwd).1, "denied");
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
                usage: String::new(),
                agent_bytes: 0,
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
                usage: String::new(),
                agent_bytes: 0,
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
            usage: String::new(),
            agent_bytes: 0,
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
}
