//! ACP desk for a local coding CLI.
//!
//! Speaks the Agent Client Protocol over stdio to one allowlisted binary.
//! `NOUS_HARNESS=grok-build` (the default) runs `grok agent stdio`.
//! `NOUS_HARNESS=cursor-agent` runs `cursor-agent acp`.
//! `claude-code` is not driven here.
//!
//! Live text stays in this process and is emitted to the operator window.
//! PostgreSQL receives only the bounded activity the TypeScript mapper accepts.

use crate::endpoint::LocalAdmissionAuthority;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const OPERATOR: &str = crate::ipc::OPERATOR_WINDOW_LABEL;
const PROMPT_LIMIT: usize = 4_000;
const MESSAGE_LIMIT: usize = 48;
const TEXT_LIMIT: usize = 8_000;

#[derive(Clone, Copy)]
pub(crate) enum AuthChoice {
    Use(&'static str),
    Skip,
    Required,
}

pub(crate) fn choose_auth_method(methods: &[String], api_key_present: bool) -> AuthChoice {
    if api_key_present && methods.iter().any(|method| method == "xai.api_key") {
        return AuthChoice::Use("xai.api_key");
    }
    // Cursor's ACP handshake advertises `cursor_login`. The CLI uses a login
    // already stored by `cursor-agent login`, or CURSOR_API_KEY in its environment.
    if methods.iter().any(|method| method == "cursor_login") {
        return AuthChoice::Use("cursor_login");
    }
    if methods.iter().any(|method| method == "cached_token") {
        return AuthChoice::Use("cached_token");
    }
    if methods.is_empty() {
        return AuthChoice::Skip;
    }
    AuthChoice::Required
}

struct Profile {
    kind: &'static str,
    names: &'static [&'static str],
    args: &'static [&'static str],
}

fn profile_named(kind: &str) -> Result<Profile, &'static str> {
    match kind {
        "cursor-agent" => Ok(Profile {
            kind: "cursor-agent",
            names: &["cursor-agent"],
            args: &["acp"],
        }),
        "claude-code" => Err("harness_unsupported"),
        _ => Ok(Profile {
            kind: "grok-build",
            names: &["grok"],
            args: &["agent", "--always-approve", "stdio"],
        }),
    }
}

fn initial_kind() -> String {
    match std::env::var("NOUS_HARNESS").unwrap_or_default().as_str() {
        "cursor-agent" => "cursor-agent".into(),
        "claude-code" => "claude-code".into(),
        _ => "grok-build".into(),
    }
}

fn model_id_ok(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'.' || byte == b'_' || byte == b'-')
}

fn cursor_model_from_env() -> String {
    let configured = std::env::var("NOUS_CURSOR_MODEL").unwrap_or_default();
    if model_id_ok(&configured) {
        configured
    } else {
        String::new()
    }
}

fn accept_model(chosen: &str, advertised: &[ModelChoice]) -> bool {
    if chosen.is_empty() || chosen == "default" {
        return true;
    }
    model_id_ok(chosen) && (advertised.is_empty() || advertised.iter().any(|item| item.id == chosen))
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

fn usable_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelChoice {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelState {
    pub current: String,
    pub options: Vec<ModelChoice>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessCard {
    pub kind: String,
    pub label: String,
    pub installed: bool,
    pub version: String,
    pub signed_in: Option<bool>,
    pub auth_hint: String,
}

#[derive(Clone, Serialize)]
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

    fn success(execution_id: Option<String>, harness: &str, status: &str) -> Self {
        Self {
            ok: true,
            reason: None,
            execution_id,
            harness: Some(harness.to_string()),
            status: Some(status.to_string()),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    role: String,
    text: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolRow {
    id: String,
    name: String,
    title: String,
    status: String,
    target: String,
    diff: String,
    sha: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanRow {
    title: String,
    status: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRow {
    path: String,
    status: String,
}

#[derive(Clone, Serialize)]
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
}

struct Thread {
    execution_id: String,
    acp_session_id: String,
    title: String,
    status: String,
    messages: Vec<Message>,
    tools: Vec<ToolRow>,
    plan: Vec<PlanRow>,
    files: Vec<FileRow>,
    usage: String,
    agent_bytes: usize,
}

struct Shared {
    stdin: Mutex<Option<std::process::ChildStdin>>,
    pending: Mutex<HashMap<i64, Sender<Value>>>,
    threads: Mutex<Vec<Thread>>,
    child: Mutex<Option<Child>>,
    next_id: Mutex<i64>,
    generation: Mutex<u64>,
    meta: Mutex<Meta>,
    app: Mutex<Option<AppHandle>>,
}

struct Meta {
    harness: String,
    model: String,
    models: Vec<ModelChoice>,
    ready: bool,
    reason: Option<String>,
    session_token: String,
    cwd: PathBuf,
}

pub struct AcpRuntime {
    shared: Shared,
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
        let profile = match profile_named(&kind) {
            Ok(profile) => profile,
            Err(reason) => return AcpReply::failure(reason),
        };
        if resolve_binary(profile.names).is_none() {
            return AcpReply::failure("harness_missing");
        }
        {
            let meta = self.shared.meta.lock().expect("acp meta");
            if meta.ready {
                return AcpReply::success(None, profile.kind, "ready");
            }
            if meta.reason.is_some() {
                return AcpReply::failure(meta.reason.as_deref().unwrap_or("not_running"));
            }
        }
        if let Err(reason) = self.ensure() {
            return AcpReply::failure(&reason);
        }
        AcpReply::success(None, profile.kind, "ready")
    }

    pub fn threads(self: &Arc<Self>) -> Vec<ThreadSnapshot> {
        let meta = self.shared.meta.lock().expect("acp meta");
        let threads = self.shared.threads.lock().expect("acp threads");
        threads
            .iter()
            .map(|thread| ThreadSnapshot {
                execution_id: thread.execution_id.clone(),
                title: thread.title.clone(),
                status: thread.status.clone(),
                harness: meta.harness.clone(),
                messages: thread.messages.clone(),
                tools: thread.tools.clone(),
                plan: thread.plan.clone(),
                files: thread.files.clone(),
                usage: thread.usage.clone(),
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
        if harness == "cursor-agent" {
            let options = read_model_options(&created);
            {
                let mut meta = self.shared.meta.lock().expect("acp meta");
                if !options.is_empty() {
                    meta.models = options.clone();
                }
            }
            if !model.is_empty() && accept_model(&model, &options) {
                let applied = self
                    .request(
                        "session/set_config_option",
                        json!({
                            "sessionId": acp_session_id,
                            "configId": "model",
                            "value": model,
                        }),
                        Duration::from_secs(15),
                    )
                    .is_ok();
                if !applied {
                    self.shared.meta.lock().expect("acp meta").model.clear();
                }
            } else if !model.is_empty() {
                self.shared.meta.lock().expect("acp meta").model.clear();
            }
        }
        {
            let mut meta = self.shared.meta.lock().expect("acp meta");
            meta.session_token = session.to_string();
            let mut threads = self.shared.threads.lock().expect("acp threads");
            threads.push(Thread {
                execution_id: execution_id.clone(),
                acp_session_id,
                title: "New thread".into(),
                status: "waiting".into(),
                messages: Vec::new(),
                tools: Vec::new(),
                plan: Vec::new(),
                files: Vec::new(),
                usage: String::new(),
                agent_bytes: 0,
            });
        }
        let harness = self.shared.meta.lock().expect("acp meta").harness.clone();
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
        AcpReply::success(Some(execution_id), &self.shared.meta.lock().expect("acp meta").harness, "waiting")
    }

    pub fn prompt(self: &Arc<Self>, execution_id: &str, text: &str) -> AcpReply {
        if !usable_id(execution_id) || text.trim().is_empty() || text.len() > PROMPT_LIMIT {
            return AcpReply::failure("invalid_input");
        }
        let acp_session_id = {
            let mut threads = self.shared.threads.lock().expect("acp threads");
            let Some(thread) = threads.iter_mut().find(|thread| thread.execution_id == execution_id) else {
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
            thread.acp_session_id.clone()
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
                let stop = value.get("stopReason").and_then(|item| item.as_str()).unwrap_or("end_turn");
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
            if let Some(thread) = threads.iter_mut().find(|thread| thread.execution_id == execution_id) {
                thread.status = status.into();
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
                "harness": self.shared.meta.lock().expect("acp meta").harness.clone(),
            }),
        );
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": status,
        }));
        match result {
            Ok(_) => AcpReply::success(
                Some(execution_id.to_string()),
                &self.shared.meta.lock().expect("acp meta").harness,
                status,
            ),
            Err(reason) => AcpReply::failure(&reason),
        }
    }

    pub fn interrupt(self: &Arc<Self>, execution_id: &str) -> AcpReply {
        let acp_session_id = {
            let threads = self.shared.threads.lock().expect("acp threads");
            match threads.iter().find(|thread| thread.execution_id == execution_id) {
                Some(thread) => thread.acp_session_id.clone(),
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
            if let Some(thread) = threads.iter_mut().find(|thread| thread.execution_id == execution_id) {
                thread.status = "interrupted".into();
            }
        }
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": "interrupted",
        }));
        AcpReply::success(
            Some(execution_id.to_string()),
            &self.shared.meta.lock().expect("acp meta").harness,
            "interrupted",
        )
    }

    pub fn resume(self: &Arc<Self>, execution_id: &str) -> AcpReply {
        if let Err(reason) = self.ensure() {
            return AcpReply::failure(&reason);
        }
        let acp_session_id = {
            let threads = self.shared.threads.lock().expect("acp threads");
            match threads.iter().find(|thread| thread.execution_id == execution_id) {
                Some(thread) => thread.acp_session_id.clone(),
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
            if let Some(thread) = threads.iter_mut().find(|thread| thread.execution_id == execution_id) {
                thread.status = "waiting".into();
            }
        }
        let harness = self.shared.meta.lock().expect("acp meta").harness.clone();
        self.record(
            execution_id,
            "session_resumed",
            json!({ "label": "Session resumed", "status": "waiting", "harness": harness.clone() }),
        );
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": "waiting",
        }));
        AcpReply::success(Some(execution_id.to_string()), &harness, "waiting")
    }

    fn ensure(self: &Arc<Self>) -> Result<(), String> {
        let kind = self.shared.meta.lock().expect("acp meta").harness.clone();
        let profile = profile_named(&kind).map_err(|reason| reason.to_string())?;
        {
            let meta = self.shared.meta.lock().expect("acp meta");
            if meta.ready {
                return Ok(());
            }
        }
        let binary = resolve_binary(profile.names).ok_or_else(|| "harness_missing".to_string())?;
        let cwd = harness_cwd();
        let mut command = Command::new(&binary);
        command
            .args(profile.args)
            .current_dir(&cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command.spawn().map_err(|_| "harness_missing".to_string())?;
        let stdout = child.stdout.take().ok_or_else(|| "harness_missing".to_string())?;
        let stderr = child.stderr.take().ok_or_else(|| "harness_missing".to_string())?;
        let stdin = child.stdin.take().ok_or_else(|| "harness_missing".to_string())?;
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut sink = Vec::new();
            let _ = std::io::Read::read_to_end(&mut reader, &mut sink);
        });
        *self.shared.stdin.lock().expect("acp stdin") = Some(stdin);
        *self.shared.child.lock().expect("acp child") = Some(child);
        {
            let mut meta = self.shared.meta.lock().expect("acp meta");
            meta.harness = profile.kind.to_string();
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
        let api_key_present = ["XAI_API_KEY", "CURSOR_API_KEY"]
            .iter()
            .any(|name| std::env::var(name).map(|value| !value.trim().is_empty()).unwrap_or(false));
        match choose_auth_method(&methods, api_key_present) {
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
        ["grok-build", "cursor-agent"]
            .into_iter()
            .filter_map(|kind| {
                let profile = profile_named(kind).ok()?;
                let binary = resolve_binary(profile.names);
                let signed_in = if active == kind {
                    if ready {
                        Some(true)
                    } else if reason.as_deref() == Some("auth_required") {
                        Some(false)
                    } else {
                        None
                    }
                } else {
                    None
                };
                Some(HarnessCard {
                    kind: profile.kind.to_string(),
                    label: match profile.kind {
                        "grok-build" => "Grok Build",
                        "cursor-agent" => "Cursor",
                        _ => profile.kind,
                    }
                    .to_string(),
                    installed: binary.is_some(),
                    version: binary.as_ref().and_then(|path| version_line(path)).unwrap_or_default(),
                    signed_in,
                    auth_hint: match profile.kind {
                        "cursor-agent" => "NO_OPEN_BROWSER=1 cursor-agent login",
                        _ => "grok login --device-auth",
                    }
                    .to_string(),
                })
            })
            .collect()
    }

    pub fn select(self: &Arc<Self>, kind: &str) -> AcpReply {
        if profile_named(kind).is_err() {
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
        if let Some(child) = self.shared.child.lock().expect("acp child").as_mut() {
            let _ = child.kill();
        }
        {
            let mut generation = self.shared.generation.lock().expect("acp generation");
            *generation = generation.saturating_add(1);
        }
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
        let chosen = if model == "default" { String::new() } else { model.to_string() };
        let advertised = self.shared.meta.lock().expect("acp meta").models.clone();
        if !accept_model(&chosen, &advertised) {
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

    fn fail(&self, reason: &str) {
        let mut meta = self.shared.meta.lock().expect("acp meta");
        meta.ready = false;
        meta.reason = Some(reason.to_string());
        if let Some(child) = self.shared.child.lock().expect("acp child").as_mut() {
            let _ = child.kill();
        }
    }

    fn request(self: &Arc<Self>, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        let id = {
            let mut next = self.shared.next_id.lock().expect("acp id");
            let id = *next;
            *next += 1;
            id
        };
        let (sender, receiver): (Sender<Value>, Receiver<Value>) = mpsc::channel();
        self.shared.pending.lock().expect("acp pending").insert(id, sender);
        let line = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        if self.write_line(&line.to_string()).is_err() {
            self.shared.pending.lock().expect("acp pending").remove(&id);
            return Err("not_running".into());
        }
        match receiver.recv_timeout(timeout) {
            Ok(value) => {
                if value.get("error").is_some() {
                    Err("harness_refused".into())
                } else {
                    Ok(value.get("result").cloned().unwrap_or(json!({})))
                }
            }
            Err(_) => {
                self.shared.pending.lock().expect("acp pending").remove(&id);
                Err("harness_timeout".into())
            }
        }
    }

    fn notify(&self, method: &str, params: Value) -> Result<(), ()> {
        let line = json!({ "jsonrpc": "2.0", "method": method, "params": params });
        self.write_line(&line.to_string())
    }

    fn write_line(&self, line: &str) -> Result<(), ()> {
        let mut stdin = self.shared.stdin.lock().expect("acp stdin");
        let stdin = stdin.as_mut().ok_or(())?;
        stdin.write_all(line.as_bytes()).map_err(|_| ())?;
        stdin.write_all(b"\n").map_err(|_| ())?;
        stdin.flush().map_err(|_| ())
    }

    fn on_line(self: &Arc<Self>, line: &str) {
        let Ok(message) = serde_json::from_str::<Value>(line) else {
            return;
        };
        if message.get("method").is_some() && message.get("id").is_some() {
            self.answer_agent(&message);
            return;
        }
        if let Some(id) = message.get("id").and_then(|value| value.as_i64()) {
            if let Some(sender) = self.shared.pending.lock().expect("acp pending").remove(&id) {
                let _ = sender.send(message);
            }
            return;
        }
        if message.get("method").and_then(|value| value.as_str()) != Some("session/update") {
            return;
        }
        let Some(update) = message.pointer("/params/update") else {
            return;
        };
        let session_id = message
            .pointer("/params/sessionId")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        self.apply_update(session_id, update);
    }

    fn answer_agent(&self, message: &Value) {
        let method = message.get("method").and_then(|value| value.as_str()).unwrap_or("");
        let id = message.get("id").cloned().unwrap_or(Value::Null);
        let result = if method == "session/request_permission" {
            let params = message.get("params").unwrap_or(&Value::Null);
            let session_id = params.get("sessionId").and_then(|value| value.as_str()).unwrap_or("");
            let title = params
                .pointer("/toolCall/title")
                .or_else(|| params.get("title"))
                .and_then(|value| value.as_str())
                .unwrap_or("Permission");
            let cwd = self.shared.meta.lock().expect("acp meta").cwd.clone();
            let (result, decision) = permission_result(params, &cwd);
            if let Some(execution_id) = self.execution_for_session(session_id) {
                self.emit(json!({
                    "executionId": execution_id,
                    "kind": "permission",
                    "title": clip(title, 80),
                    "decision": decision,
                    "status": "completed",
                }));
            }
            result
        } else {
            self.write_line(
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32601, "message": "method_not_supported" }
                })
                .to_string(),
            )
            .ok();
            return;
        };
        let _ = self.write_line(&json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string());
    }

    fn apply_update(&self, session_id: &str, update: &Value) {
        let kind = update.get("sessionUpdate").and_then(|value| value.as_str()).unwrap_or("");
        let mut threads = self.shared.threads.lock().expect("acp threads");
        let Some(thread) = threads.iter_mut().find(|thread| thread.acp_session_id == session_id) else {
            return;
        };
        let execution_id = thread.execution_id.clone();
        match kind {
            "agent_message_chunk" | "agent_thought_chunk" => {
                let text = update.pointer("/content/text").and_then(|value| value.as_str()).unwrap_or("");
                if text.is_empty() {
                    return;
                }
                let role = if kind == "agent_thought_chunk" { "thought" } else { "agent" };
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
                let id = update.get("toolCallId").and_then(|value| value.as_str()).unwrap_or("tool");
                let name = update
                    .get("kind")
                    .or_else(|| update.get("title"))
                    .and_then(|value| value.as_str())
                    .unwrap_or("tool");
                let title = update.get("title").and_then(|value| value.as_str()).unwrap_or(name);
                let status = update.get("status").and_then(|value| value.as_str()).unwrap_or("running");
                let target = tool_target(update);
                let diff = tool_diff(update);
                let sha = tool_sha(update);
                let opened = name == "read";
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
                        title: clip(title, 80),
                        status: status.to_string(),
                        target: target.clone(),
                        diff: diff.clone(),
                        sha: sha.clone(),
                    });
                }
                let path = relative_location(update);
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
                }
                let tool_name = clip(name, 40);
                let file_path = path.clone();
                let edits_files = matches!(name, "edit" | "delete" | "move" | "write");
                let payload = json!({
                    "executionId": execution_id,
                    "kind": "tool",
                    "toolId": id,
                    "toolName": tool_name,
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
                            "harness": self.shared.meta.lock().expect("acp meta").harness.clone(),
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
                                "harness": self.shared.meta.lock().expect("acp meta").harness.clone(),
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
                        let status = entry.get("status").and_then(|value| value.as_str()).unwrap_or("pending");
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
                        "harness": self.shared.meta.lock().expect("acp meta").harness.clone(),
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
                    self.emit(json!({
                        "executionId": execution_id,
                        "kind": "title",
                        "title": thread.title,
                    }));
                }
            }
            "usage_update" => {
                let used = update.get("used").or_else(|| update.get("usedTokens")).and_then(|value| value.as_u64());
                let size = update.get("size").or_else(|| update.get("limit")).and_then(|value| value.as_u64());
                if let (Some(used), Some(size)) = (used, size) {
                    thread.usage = format!("{used}/{size}");
                    self.emit(json!({
                        "executionId": execution_id,
                        "kind": "usage",
                        "text": thread.usage,
                    }));
                }
            }
            _ => {}
        }
    }

    fn record(&self, execution_id: &str, activity: &str, mut body: Value) {
        let token = self.shared.meta.lock().expect("acp meta").session_token.clone();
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

    fn emit(&self, payload: Value) {
        let app = self.shared.app.lock().expect("acp app");
        if let Some(app) = app.as_ref() {
            let _ = app.emit_to(OPERATOR, "nous://acp", payload);
        }
    }
}

fn push_message(messages: &mut Vec<Message>, role: &str, text: &str) {
    if let Some(last) = messages.last_mut() {
        if last.role == role && last.text.len() < TEXT_LIMIT {
            last.text.push_str(text);
            if last.text.len() > TEXT_LIMIT {
                last.text.truncate(TEXT_LIMIT);
            }
            return;
        }
    }
    messages.push(Message {
        role: role.to_string(),
        text: clip(text, TEXT_LIMIT),
    });
    if messages.len() > MESSAGE_LIMIT {
        let extra = messages.len() - MESSAGE_LIMIT;
        messages.drain(0..extra);
    }
}

fn clip(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

impl AcpRuntime {
    fn execution_for_session(&self, session_id: &str) -> Option<String> {
        self.shared
            .threads
            .lock()
            .expect("acp threads")
            .iter()
            .find(|thread| thread.acp_session_id == session_id)
            .map(|thread| thread.execution_id.clone())
    }
}

fn tool_target(update: &Value) -> String {
    if let Some(path) = relative_location(update) {
        return path;
    }
    let command = update
        .pointer("/rawInput/command")
        .or_else(|| update.pointer("/rawInput/cmd"))
        .and_then(|value| value.as_str())
        .unwrap_or("");
    let first = command.split_whitespace().next().unwrap_or("");
    if first.is_empty() || first.contains('/') || first.len() > 40 {
        return String::new();
    }
    first.to_string()
}

fn relative_location(update: &Value) -> Option<String> {
    let raw = update
        .pointer("/locations/0/path")
        .or_else(|| update.pointer("/rawInput/path"))
        .and_then(|value| value.as_str())?;
    let path = raw.replace('\\', "/");
    if path.is_empty()
        || path.len() > 240
        || path.starts_with('/')
        || path.contains("..")
        || path.chars().nth(1) == Some(':')
    {
        return None;
    }
    Some(path)
}

fn permission_result(params: &Value, cwd: &Path) -> (Value, &'static str) {
    let allow = permission_path(params).map(|path| path_in_workspace(&path, cwd)).unwrap_or(true);
    let wanted = if allow { "allow" } else { "reject" };
    let option_id = params.get("options").and_then(|value| value.as_array()).and_then(|options| {
        options
            .iter()
            .filter_map(|option| {
                option
                    .get("optionId")
                    .or_else(|| option.get("id"))
                    .and_then(|value| value.as_str())
                    .map(str::to_string)
            })
            .find(|id| id.to_ascii_lowercase().contains(wanted))
            .or_else(|| {
                if allow {
                    options.first().and_then(|option| {
                        option
                            .get("optionId")
                            .or_else(|| option.get("id"))
                            .and_then(|value| value.as_str())
                            .map(str::to_string)
                    })
                } else {
                    None
                }
            })
    });
    match option_id {
        Some(option_id) => (
            json!({ "outcome": { "outcome": "selected", "optionId": option_id } }),
            if allow { "allowed" } else { "denied" },
        ),
        None => (json!({ "outcome": { "outcome": "cancelled" } }), if allow { "allowed" } else { "denied" }),
    }
}

/// A permission with no path is treated as workspace-scoped. An absolute path
/// must stay under the thread directory. `..` is always outside.
fn path_in_workspace(raw: &str, cwd: &Path) -> bool {
    if raw.split(['/', '\\']).any(|part| part == "..") {
        return false;
    }
    if raw.len() > 1 && raw.as_bytes().get(1) == Some(&b':') {
        return false;
    }
    let path = Path::new(raw);
    if path.is_absolute() {
        return path.starts_with(cwd);
    }
    true
}

fn read_model_options(created: &Value) -> Vec<ModelChoice> {
    let mut out = Vec::new();
    let listed = created
        .pointer("/models/availableModels")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    for item in listed.iter().take(32) {
        let Some(id) = item.get("modelId").and_then(|value| value.as_str()) else {
            continue;
        };
        if !model_id_ok(id) {
            continue;
        }
        let label = item.get("name").and_then(|value| value.as_str()).unwrap_or(id);
        out.push(ModelChoice {
            id: id.to_string(),
            label: clip(label, 80),
        });
    }
    if !out.is_empty() {
        return out;
    }
    let options = created
        .pointer("/configOptions")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    for option in options {
        if option.get("id").and_then(|value| value.as_str()) != Some("model") {
            continue;
        }
        let values = option.get("options").and_then(|value| value.as_array()).cloned().unwrap_or_default();
        for item in values.iter().take(32) {
            let Some(id) = item.get("value").and_then(|value| value.as_str()) else {
                continue;
            };
            if !model_id_ok(id) {
                continue;
            }
            let label = item.get("name").and_then(|value| value.as_str()).unwrap_or(id);
            out.push(ModelChoice {
                id: id.to_string(),
                label: clip(label, 80),
            });
        }
    }
    out
}

fn tool_diff(update: &Value) -> String {
    let Some(items) = update.get("content").and_then(|value| value.as_array()) else {
        return String::new();
    };
    let mut out = String::new();
    for item in items.iter().take(4) {
        if item.get("type").and_then(|value| value.as_str()) != Some("diff") {
            continue;
        }
        let path = item.get("path").and_then(|value| value.as_str()).unwrap_or("");
        if path.is_empty() || path.starts_with('/') || path.contains("..") || path.chars().nth(1) == Some(':') {
            continue;
        }
        let old = item.get("oldText").and_then(|value| value.as_str()).unwrap_or("");
        let new = item.get("newText").and_then(|value| value.as_str()).unwrap_or("");
        let piece = format!("--- {path}\n-{old}\n+{new}\n");
        if out.len() + piece.len() > 4_000 {
            break;
        }
        out.push_str(&piece);
    }
    out
}

fn tool_sha(update: &Value) -> String {
    for pointer in ["/rawOutput/sha", "/rawOutput/commit", "/rawOutput/oid", "/sha"] {
        if let Some(value) = update.pointer(pointer).and_then(|item| item.as_str()) {
            let trimmed = value.trim();
            if (7..=40).contains(&trimmed.len()) && trimmed.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return trimmed.to_string();
            }
        }
    }
    String::new()
}

fn permission_path(params: &Value) -> Option<String> {
    params
        .pointer("/toolCall/locations/0/path")
        .or_else(|| params.pointer("/toolCall/rawInput/path"))
        .or_else(|| params.get("path"))
        .and_then(|value| value.as_str())
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_prefers_an_api_key_method_only_when_one_is_present() {
        let methods = vec!["cached_token".into(), "xai.api_key".into()];
        assert!(matches!(choose_auth_method(&methods, true), AuthChoice::Use("xai.api_key")));
        assert!(matches!(choose_auth_method(&methods, false), AuthChoice::Use("cached_token")));
        assert!(matches!(
            choose_auth_method(&["cursor_login".into()], false),
            AuthChoice::Use("cursor_login")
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
        assert!(!accept_model("not-advertised", &[ModelChoice {
            id: "gpt-5".into(),
            label: "GPT-5".into(),
        }]));
        assert!(accept_model("gpt-5", &[ModelChoice {
            id: "gpt-5".into(),
            label: "GPT-5".into(),
        }]));
        let listed = read_model_options(&json!({
            "models": { "availableModels": [{ "modelId": "gpt-5", "name": "GPT-5" }] }
        }));
        assert_eq!(listed[0].id, "gpt-5");
        assert_eq!(listed[0].label, "GPT-5");
    }

    #[test]
    fn a_tool_update_keeps_a_workspace_diff_and_a_sha() {
        let update = json!({
            "kind": "edit",
            "content": [{ "type": "diff", "path": "src/lib/api.ts", "oldText": "a", "newText": "b" }],
            "rawOutput": { "sha": "abc123def456" }
        });
        assert!(tool_diff(&update).contains("src/lib/api.ts"));
        assert_eq!(tool_sha(&update), "abc123def456");
        let outside = json!({
            "content": [{ "type": "diff", "path": "/etc/passwd", "oldText": "x", "newText": "y" }],
            "rawOutput": { "sha": "not a sha" }
        });
        assert!(tool_diff(&outside).is_empty());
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
        let update = json!({ "locations": [{ "path": "/tmp/secret.ts" }] });
        assert!(relative_location(&update).is_none());
        let update = json!({ "locations": [{ "path": "src/lib/api.ts" }] });
        assert_eq!(relative_location(&update).as_deref(), Some("src/lib/api.ts"));
    }
}
