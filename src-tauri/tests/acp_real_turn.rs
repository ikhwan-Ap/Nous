// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Headless ACP smoke for `AcpRuntime`.
//!
//! The default test speaks to a temp mock `cursor-agent` and a loopback
//! admission stand-in. `real_cursor_agent_single_turn` is `#[ignore]` and is
//! the only path that may launch the installed CLI. It never runs `login`.
//!
//! `cargo test --test acp_real_turn` also compiles `nous-host`. With the
//! default `custom-protocol` feature, `tauri::generate_context!` requires
//! `frontendDist` (`../dist`) at compile time, before this test can run.
//! The acceptance runner creates an empty `dist/` for that invocation.
//! This file cannot create it first, and `dist/` is not a committed fixture.

use nous_local_host::acp::AcpRuntime;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::fs;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

const PREFERRED_MODELS: &[&str] = &[
    "composer-2.5[fast=true]",
    "gemini-4-hydrogen[context=300k,reasoning_effort=high]",
];
const LIVE_PROMPT: &str = "Reply with exactly: NOUS_CURSOR_OK";
const BLOCKED_AUTH: &str = "BLOCKED: cursor-agent auth_required — owner must sign in manually";
const TURN_BUDGET: Duration = Duration::from_secs(45);

fn env_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct EnvGuard {
    saved: Vec<(&'static str, Option<String>)>,
}

impl EnvGuard {
    fn new() -> Self {
        Self { saved: Vec::new() }
    }

    fn set(&mut self, key: &'static str, value: Option<&str>) {
        if !self.saved.iter().any(|(saved, _)| *saved == key) {
            self.saved.push((key, std::env::var(key).ok()));
        }
        // SAFETY: this integration test is the only thread mutating these
        // variables, and it holds `env_lock` for the whole turn.
        unsafe {
            match value {
                Some(value) => std::env::set_var(key, value),
                None => std::env::remove_var(key),
            }
        }
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        for (key, value) in self.saved.drain(..).rev() {
            // SAFETY: same exclusive env lock as `set`.
            unsafe {
                match value {
                    Some(value) => std::env::set_var(key, value),
                    None => std::env::remove_var(key),
                }
            }
        }
    }
}

/// Exact advertised slugs only. The bracketed suffix is part of the id.
fn pick_cheapest_cursor_model(advertised: &[String]) -> Option<String> {
    for slug in PREFERRED_MODELS {
        if advertised.iter().any(|item| item == slug) {
            return Some((*slug).to_string());
        }
    }
    if let Some(fast) = advertised.iter().find(|slug| slug.contains("fast=true")) {
        return Some(fast.clone());
    }
    advertised
        .iter()
        .find(|slug| slug.as_str() == "default[]")
        .cloned()
}

fn fixture_session_result() -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../src/integrations/cursor/__fixtures__/cursor-init-new.jsonl");
    let raw = fs::read_to_string(path).expect("cursor wire fixture");
    let line = raw
        .lines()
        .find(|line| line.contains("\"availableModes\"") && line.contains("\"configOptions\""))
        .expect("session/new result line");
    let parsed: Value = serde_json::from_str(line).expect("fixture json");
    let mut result = parsed.get("result").cloned().unwrap_or(Value::Null);
    if let Some(object) = result.as_object_mut() {
        object.insert("sessionId".into(), json!("acp-mock-session"));
    }
    result
}

fn process_command_lines() -> Vec<(i32, String)> {
    let mut rows = Vec::new();
    let Ok(entries) = fs::read_dir("/proc") else {
        return rows;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if !name.bytes().all(|byte| byte.is_ascii_digit()) {
            continue;
        }
        let Ok(pid) = name.parse::<i32>() else {
            continue;
        };
        let Ok(bytes) = fs::read(entry.path().join("cmdline")) else {
            continue;
        };
        let command = String::from_utf8_lossy(&bytes).replace('\0', " ");
        if !command.trim().is_empty() {
            rows.push((pid, command));
        }
    }
    rows
}

fn is_cursor_agent_command(command: &str) -> bool {
    command.split_whitespace().any(|token| {
        token == "cursor-agent" || token.rsplit('/').next() == Some("cursor-agent")
    })
}

fn cursor_agent_pids() -> BTreeSet<i32> {
    process_command_lines()
        .into_iter()
        .filter(|(_, command)| is_cursor_agent_command(command))
        .map(|(pid, _)| pid)
        .collect()
}

fn pids_containing(marker: &str) -> BTreeSet<i32> {
    process_command_lines()
        .into_iter()
        .filter(|(_, command)| command.contains(marker))
        .map(|(pid, _)| pid)
        .collect()
}

struct AdmissionStandIn {
    stop: Arc<AtomicBool>,
    address: SocketAddr,
    _root: PathBuf,
}

impl Drop for AdmissionStandIn {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = TcpStream::connect(self.address);
        let _ = fs::remove_dir_all(&self._root);
    }
}

fn http_reply(status: u16, reason: &str, body: &str) -> Vec<u8> {
    format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
    .into_bytes()
}

fn read_http_request(stream: &mut TcpStream) -> String {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf = Vec::new();
    let mut chunk = [0u8; 2048];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                buf.extend_from_slice(&chunk[..read]);
                if let Some(split) = buf.windows(4).position(|window| window == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buf[..split]);
                    let length = head
                        .lines()
                        .find_map(|line| {
                            let (name, value) = line.split_once(':')?;
                            if name.eq_ignore_ascii_case("content-length") {
                                value.trim().parse::<usize>().ok()
                            } else {
                                None
                            }
                        })
                        .unwrap_or(0);
                    if buf.len() >= split + 4 + length {
                        break;
                    }
                }
                if buf.len() > 65_536 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    String::from_utf8_lossy(&buf).into_owned()
}

fn spawn_admission(root: &Path) -> AdmissionStandIn {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind admission");
    let address = listener.local_addr().expect("admission addr");
    let nous = root.join("nous");
    fs::create_dir_all(&nous).expect("nous dir");
    fs::write(
        nous.join("host-endpoint.json"),
        serde_json::to_string(&json!({
            "bind": "127.0.0.1",
            "port": address.port(),
            "token": "mock-endpoint-token",
        }))
        .expect("endpoint json"),
    )
    .expect("write host-endpoint.json");
    let stop = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&stop);
    std::thread::spawn(move || {
        for incoming in listener.incoming() {
            if flag.load(Ordering::Relaxed) {
                break;
            }
            let Ok(mut stream) = incoming else { break };
            if flag.load(Ordering::Relaxed) {
                break;
            }
            let request = read_http_request(&mut stream);
            let first = request.lines().next().unwrap_or("");
            let (status, reason, body) = if first.starts_with("POST /api/host-control/session/start ")
            {
                (
                    200,
                    "OK",
                    r#"{"status":"started","executionId":"desktop.exec.mockturn01","taskId":"desktop.task.mockturn01"}"#,
                )
            } else if first.starts_with("POST /api/host-control/acp-activity ") {
                (200, "OK", r#"{"ok":true}"#)
            } else {
                (404, "Not Found", r#"{"status":"refused","reason":"not_admitted"}"#)
            };
            let _ = stream.write_all(&http_reply(status, reason, body));
            let _ = stream.flush();
        }
    });
    AdmissionStandIn {
        stop,
        address,
        _root: root.to_path_buf(),
    }
}

fn write_mock_agent(dir: &Path, session_result: &Value) {
    fs::create_dir_all(dir).expect("mock bin dir");
    fs::write(
        dir.join("session-new.json"),
        serde_json::to_string(session_result).expect("session result"),
    )
    .expect("session-new.json");
    let script = r#"#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const dir = path.dirname(process.argv[1]);
const sessionResult = JSON.parse(fs.readFileSync(path.join(dir, 'session-new.json'), 'utf8'));
function send(obj) {
  fs.writeSync(1, JSON.stringify(obj) + '\n');
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const method = msg.method;
  if (typeof method === 'string') {
    fs.appendFileSync(path.join(dir, 'methods.log'), method + '\n');
  }
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [{ id: 'cursor_login', name: 'Cursor Login' }] } });
  } else if (method === 'authenticate') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  } else if (method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: sessionResult });
  } else if (method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  } else if (method === 'session/prompt') {
    const sessionId = (msg.params && msg.params.sessionId) || sessionResult.sessionId;
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'm-mock-1',
          content: { type: 'text', text: 'mock-ack' }
        }
      }
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
"#;
    let path = dir.join("cursor-agent");
    fs::write(&path, script).expect("mock cursor-agent");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = fs::metadata(&path).expect("metadata").permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&path, permissions).expect("chmod mock");
    }
}

fn model_ids(options: &[nous_local_host::acp::ConfigOptionDto]) -> Vec<String> {
    options
        .iter()
        .find(|option| option.id == "model")
        .map(|option| option.options.iter().map(|choice| choice.id.clone()).collect())
        .unwrap_or_default()
}

#[test]
fn mock_acp_turn_reaps_the_child() {
    let _lock = env_lock();
    let mut env = EnvGuard::new();
    let root = std::env::temp_dir().join(format!(
        "nous-acp-mock-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).expect("temp root");
    let bin = root.join("bin");
    let cwd = root.join("cwd");
    fs::create_dir_all(&cwd).expect("cwd");
    let session_result = fixture_session_result();
    write_mock_agent(&bin, &session_result);
    let _admission = spawn_admission(&root);

    let path = std::env::var("PATH").unwrap_or_default();
    let separator = if cfg!(windows) { ';' } else { ':' };
    env.set(
        "PATH",
        Some(&format!("{}{separator}{path}", bin.display())),
    );
    env.set("NOUS_HARNESS", Some("cursor-agent"));
    env.set("NOUS_HARNESS_CWD", Some(&cwd.to_string_lossy()));
    env.set("LOCALAPPDATA", Some(&root.to_string_lossy()));
    env.set("NOUS_CURSOR_MODEL", None);
    env.set("CURSOR_API_KEY", None);

    let before = cursor_agent_pids();
    let runtime = AcpRuntime::new();
    let status = runtime.status();
    assert!(status.ok, "mock status failed: {status:?}");

    let opened = runtime.open("mock.session.1");
    assert!(opened.ok, "mock open failed: {:?}", opened.reason);
    let execution_id = opened.execution_id.expect("execution id");
    assert_eq!(execution_id, "desktop.exec.mockturn01");

    let threads = runtime.threads();
    assert_eq!(threads.len(), 1);
    assert_eq!(threads[0].harness, "cursor-agent");
    assert_eq!(threads[0].execution_id, execution_id);
    let advertised = model_ids(&threads[0].config_options);
    let model = pick_cheapest_cursor_model(&advertised).expect("advertised model");
    assert_eq!(model, "composer-2.5[fast=true]");
    assert!(model.contains('['), "model slug must keep its bracket suffix");

    let selected = runtime.set_option(&execution_id, "model", &model);
    assert!(selected.ok, "set_option failed: {:?}", selected.reason);
    let current = runtime.threads()[0]
        .config_options
        .iter()
        .find(|option| option.id == "model")
        .and_then(|option| option.current_value.clone());
    assert_eq!(current.as_deref(), Some(model.as_str()));

    let prompted = runtime.prompt(&execution_id, "ping");
    assert!(prompted.ok, "prompt failed: {:?}", prompted.reason);
    let snapshot = &runtime.threads()[0];
    assert_eq!(snapshot.status, "waiting");
    assert_eq!(snapshot.harness, "cursor-agent");
    assert!(snapshot.messages.iter().any(|message| message.role == "user" && message.text == "ping"));
    assert!(snapshot
        .messages
        .iter()
        .any(|message| message.role == "agent" && message.text == "mock-ack"));
    let mock_bytes: usize = snapshot
        .messages
        .iter()
        .filter(|message| message.role == "agent")
        .map(|message| message.text.len())
        .sum();
    assert!(mock_bytes > 0, "mock turn produced no assistant bytes");

    let methods = fs::read_to_string(bin.join("methods.log")).unwrap_or_default();
    assert_eq!(
        methods.lines().collect::<Vec<_>>(),
        vec![
            "initialize",
            "authenticate",
            "session/new",
            "session/set_config_option",
            "session/prompt",
        ]
    );

    assert!(
        runtime.shutdown(Duration::from_secs(5)),
        "mock child was not reaped"
    );
    std::thread::sleep(Duration::from_millis(200));
    let leaked: Vec<i32> = cursor_agent_pids().difference(&before).copied().collect();
    assert!(leaked.is_empty(), "leaked cursor-agent pids: {leaked:?}");
    assert!(
        pids_containing(&bin.join("cursor-agent").to_string_lossy()).is_empty(),
        "mock cursor-agent script still running"
    );
}

#[test]
#[ignore]
fn real_cursor_agent_single_turn() {
    let _lock = env_lock();
    let mut env = EnvGuard::new();
    let harness = std::env::var("NOUS_HARNESS").unwrap_or_default();
    let cwd = std::env::var("NOUS_HARNESS_CWD").unwrap_or_default();
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let session = std::env::var("NOUS_TEST_SESSION_TOKEN").unwrap_or_default();
    assert_eq!(harness, "cursor-agent", "NOUS_HARNESS must be cursor-agent");
    assert!(
        Path::new(&cwd).is_absolute() && Path::new(&cwd).is_dir(),
        "NOUS_HARNESS_CWD must be an absolute directory"
    );
    assert!(
        Path::new(&local).join("nous/host-endpoint.json").is_file(),
        "LOCALAPPDATA/nous/host-endpoint.json is missing"
    );
    assert!(!session.is_empty(), "NOUS_TEST_SESSION_TOKEN is missing");
    // Selection comes from the advertised list, not a pre-set model id.
    env.set("NOUS_CURSOR_MODEL", None);

    let before = cursor_agent_pids();
    let runtime = AcpRuntime::new();
    let status = runtime.status();
    if !status.ok && status.reason.as_deref() == Some("auth_required") {
        eprintln!("{BLOCKED_AUTH}");
        panic!("{BLOCKED_AUTH}");
    }
    if !status.ok && status.reason.as_deref() == Some("harness_missing") {
        eprintln!("BLOCKED: cursor-agent missing — owner must install and sign in manually");
        panic!("BLOCKED: cursor-agent missing — owner must install and sign in manually");
    }
    assert!(status.ok, "cursor-agent status failed: {status:?}");

    let opened = runtime.open(&session);
    assert!(opened.ok, "open failed: {:?}", opened.reason);
    let execution_id = opened.execution_id.expect("execution id");
    let threads = runtime.threads();
    assert!(!threads.is_empty(), "open produced no thread");
    let advertised = model_ids(&threads[0].config_options);
    let model = pick_cheapest_cursor_model(&advertised).unwrap_or_else(|| {
        panic!("no cheapest advertised model in {advertised:?}");
    });
    assert!(
        advertised.iter().any(|slug| slug == &model),
        "chosen model was not advertised"
    );
    let selected = runtime.set_option(&execution_id, "model", &model);
    assert!(selected.ok, "set_option failed: {:?}", selected.reason);

    let (sender, receiver) = mpsc::channel();
    let worker = Arc::clone(&runtime);
    let prompt_execution = execution_id.clone();
    std::thread::spawn(move || {
        let reply = worker.prompt(&prompt_execution, LIVE_PROMPT);
        let _ = sender.send(reply);
    });
    let reply = match receiver.recv_timeout(TURN_BUDGET) {
        Ok(reply) => reply,
        Err(_) => {
            let _ = runtime.shutdown(Duration::from_secs(5));
            panic!("turn exceeded 45s");
        }
    };
    assert!(reply.ok, "prompt failed: {:?}", reply.reason);
    let snapshot = &runtime.threads()[0];
    assert_eq!(snapshot.status, "waiting");
    let bytes: usize = snapshot
        .messages
        .iter()
        .filter(|message| message.role == "agent")
        .map(|message| message.text.len())
        .sum();
    assert!(bytes > 0, "succeeded turn produced no assistant bytes");
    let outcome = if snapshot.status == "waiting" && bytes > 0 {
        "succeeded"
    } else {
        "failed"
    };
    println!(
        "NOUS_ACP_TURN_METRICS {}",
        json!({
            "executionId": execution_id,
            "model": model,
            "status": snapshot.status,
            "outcome": outcome,
            "bytes": bytes,
        })
    );

    assert!(
        runtime.shutdown(Duration::from_secs(5)),
        "cursor-agent child was not reaped"
    );
    std::thread::sleep(Duration::from_millis(300));
    let leaked: Vec<i32> = cursor_agent_pids().difference(&before).copied().collect();
    assert!(
        leaked.is_empty(),
        "shutdown left cursor-agent pids: {leaked:?}"
    );
}
