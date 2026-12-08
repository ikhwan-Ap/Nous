// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! US-25 Phase 1 integration tests for Claude (`claude-code`) on the ACP desk
//! via a mock `claude-agent-acp` Node stdio adapter (0 live Claude turns, 0 logins).
//!
//! Covers:
//! 1. Live-verified handshake (`protocolVersion: 1`, `loadSession: true`, `authMethods: []`)
//!    takes `AuthChoice::Skip` (no `authenticate` RPC).
//! 2. `session/new` success with `configOptions` incl. `bypassPermissions`: stripped from
//!    thread options and rejected by `set_option`; `session/fork` never called.
//! 3. `session/new` auth errors (plain `-32000 Authentication required` and `--hide-claude-auth`
//!    `claude_subscription_not_supported`) map cleanly to `auth_required`.
//! 4. `session/request_permission` with `allow-once` (`allow_once`), `allow-with-updates`
//!    (`allow_always`), and `reject` (`reject_once`): `allow_always` is stripped/never offered,
//!    never auto-selected, and fails closed when it is the only allow option.
//! 5. Env scrub/inject/pass-through rules and `claudeApiKeyOnly` spawn args (`[]` vs
//!    `["--hide-claude-auth"]`), plus cross-harness/K2 Anthropic secret stripping and
//!    missing `claude` CLI refusal (`claude_cli_missing`).
//! 6. Held fallback (`claude-code` in `HELD_FALLBACK_HARNESSES` excluded from effective order).
//! 7. Cold-restart `session/load` replay filtering on `claude-code` (zero duplicated durable
//!    turn/tool activity; `session_resumed` posted).

#![cfg(unix)]

use nous_local_host::acp::commands::settings::{secret_set_impl, settings_update_impl};
use nous_local_host::acp::provider_env::{
    build_harness_spawn_spec, build_k2_worker_spawn_spec, resolve_provider_credential,
    ActiveSource,
};
use nous_local_host::acp::thread_index::{
    compute_cwd_digest, now_iso8601_utc, safe_persisted_thread_title, ResumableThreadRow,
    ThreadIndexStore,
};
use nous_local_host::acp::AcpRuntime;
use nous_local_host::keychain::{InMemoryKeychain, KeychainBackend, SecretString};
use nous_local_host::settings_store::{
    compute_effective_fallback_order, GlobalSettings, ProviderSettings, ProviderSettingsPatch,
    SecretSetting, SettingProvenance, SettingsError, SettingsStore, SettingsUpdateInput,
    HELD_FALLBACK_HARNESSES,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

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
        unsafe {
            match value {
                Some(v) => std::env::set_var(key, v),
                None => std::env::remove_var(key),
            }
        }
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        for (key, value) in self.saved.drain(..).rev() {
            unsafe {
                match value {
                    Some(v) => std::env::set_var(key, v),
                    None => std::env::remove_var(key),
                }
            }
        }
    }
}

#[derive(Clone, Debug)]
struct CapturedActivity {
    body: Value,
}

struct MockAuthorityServer {
    stop: Arc<AtomicBool>,
    addr: SocketAddr,
    activities: Arc<Mutex<Vec<CapturedActivity>>>,
}

impl Drop for MockAuthorityServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = TcpStream::connect(self.addr);
    }
}

fn read_http_request(stream: &mut TcpStream) -> String {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                buf.extend_from_slice(&chunk[..read]);
                if let Some(split) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buf[..split]);
                    let content_len = head
                        .lines()
                        .find_map(|line| {
                            let (k, v) = line.split_once(':')?;
                            if k.eq_ignore_ascii_case("content-length") {
                                v.trim().parse::<usize>().ok()
                            } else {
                                None
                            }
                        })
                        .unwrap_or(0);
                    if buf.len() >= split + 4 + content_len {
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

fn write_http_json(stream: &mut TcpStream, status: &str, body: &Value) {
    let payload = body.to_string();
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
        payload.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn start_mock_authority() -> (MockAuthorityServer, String) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind mock authority");
    let addr = listener.local_addr().expect("addr");
    let stop = Arc::new(AtomicBool::new(false));
    let activities = Arc::new(Mutex::new(Vec::new()));
    let exec_counter = Arc::new(AtomicUsize::new(1));
    let token = "us25-claude-authority-token".to_string();

    let stop_bg = Arc::clone(&stop);
    let acts_bg = Arc::clone(&activities);
    let exec_bg = Arc::clone(&exec_counter);
    std::thread::spawn(move || {
        while !stop_bg.load(Ordering::Relaxed) {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            if stop_bg.load(Ordering::Relaxed) {
                break;
            }
            let raw = read_http_request(&mut stream);
            let mut parts = raw.splitn(2, "\r\n\r\n");
            let head = parts.next().unwrap_or("");
            let body_str = parts.next().unwrap_or("");
            let first_line = head.lines().next().unwrap_or("");
            let path = first_line.split_whitespace().nth(1).unwrap_or("");

            if path == "/api/host-control/session/bootstrap" {
                write_http_json(
                    &mut stream,
                    "200 OK",
                    &json!({
                        "projectId": "nous-us25",
                        "projectSlug": "nous",
                        "sessionToken": "us25-bootstrapped-session"
                    }),
                );
            } else if path == "/api/host-control/session/start" {
                let n = exec_bg.fetch_add(1, Ordering::Relaxed);
                write_http_json(
                    &mut stream,
                    "200 OK",
                    &json!({
                        "executionId": format!("desktop.exec.us25.{n:02}"),
                        "projectId": "nous-us25"
                    }),
                );
            } else if path.starts_with("/api/host-control/start-context") {
                write_http_json(&mut stream, "404 Not Found", &json!({ "error": "none" }));
            } else if path == "/api/host-control/acp-activity" {
                let parsed: Value = serde_json::from_str(body_str).unwrap_or(Value::Null);
                acts_bg
                    .lock()
                    .unwrap()
                    .push(CapturedActivity { body: parsed });
                write_http_json(&mut stream, "200 OK", &json!({ "ok": true }));
            } else {
                write_http_json(&mut stream, "404 Not Found", &json!({ "error": "unknown" }));
            }
        }
    });

    (
        MockAuthorityServer {
            stop,
            addr,
            activities,
        },
        token,
    )
}

fn write_handoff_file(root: &Path, addr: SocketAddr, token: &str) {
    let dir = root.join("nous");
    fs::create_dir_all(&dir).expect("mkdir handoff");
    let path = dir.join("host-endpoint.json");
    let payload = json!({
        "bind": "127.0.0.1",
        "port": addr.port(),
        "token": token,
    });
    fs::write(&path, payload.to_string()).expect("write handoff");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).expect("chmod 0600");
}

fn make_executable(path: &Path, body: &str) {
    fs::write(path, body).expect("write script");
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).expect("chmod 0755");
}

fn write_mock_claude_cli(dir: &Path) -> PathBuf {
    let p = dir.join("claude");
    make_executable(
        &p,
        "#!/bin/sh\nif [ \"$1\" = \"auth\" ]; then\n  echo '{\"loggedIn\":true}'\n  exit 0\nfi\nexit 0\n",
    );
    p
}

/// Write a mock `claude-agent-acp` Node script whose behavior is controlled by
/// `MOCK_CLAUDE_MODE` (via env or baked into the script).
fn write_mock_claude_adapter(dir: &Path, name: &str, mode: &str) -> PathBuf {
    let log_path = dir.join(format!("{name}.rpc.jsonl"));
    let env_dump_path = dir.join(format!("{name}.env.json"));
    let spawns_log_path = dir.join(format!("{name}.spawns.jsonl"));
    let script_path = dir.join(name);
    let body = format!(
        r#"#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');

const MODE = {mode_json};
const LOG_PATH = {log_json};
const ENV_DUMP_PATH = {env_json};
const SPAWNS_LOG_PATH = {spawns_json};

const spawnRecord = {{
  pid: process.pid,
  argv: process.argv.slice(2),
  env: {{
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? null,
    ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN ?? null,
    CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR ?? null,
    CLAUDE_CODE_USE_BEDROCK: process.env.CLAUDE_CODE_USE_BEDROCK ?? null,
    CLAUDE_CODE_USE_VERTEX: process.env.CLAUDE_CODE_USE_VERTEX ?? null,
    AWS_REGION: process.env.AWS_REGION ?? null,
    ANTHROPIC_VERTEX_PROJECT_ID: process.env.ANTHROPIC_VERTEX_PROJECT_ID ?? null,
    CLOUD_ML_REGION: process.env.CLOUD_ML_REGION ?? null,
    CLAUDE_CODE_EXECUTABLE: process.env.CLAUDE_CODE_EXECUTABLE ?? null,
    CLAUDE_AGENT_ACP_PROTOCOL: process.env.CLAUDE_AGENT_ACP_PROTOCOL ?? null,
    XAI_API_KEY: process.env.XAI_API_KEY ?? null,
    CURSOR_API_KEY: process.env.CURSOR_API_KEY ?? null,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY ?? null,
  }},
}};
fs.writeFileSync(ENV_DUMP_PATH, JSON.stringify(spawnRecord));
fs.appendFileSync(SPAWNS_LOG_PATH, JSON.stringify(spawnRecord) + '\n');

function log(obj) {{
  fs.appendFileSync(LOG_PATH, JSON.stringify(obj) + '\n');
}}

function send(obj) {{
  process.stdout.write(JSON.stringify(obj) + '\n');
}}

let pendingPromptId = null;
let pendingSessionId = 'claude-sess-001';
let nextPermId = 9001;
const waitingPerms = new Map();

const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
rl.on('line', (line) => {{
  if (!line.trim()) return;
  let msg;
  try {{ msg = JSON.parse(line); }} catch {{ return; }}
  log(msg);

  // Answer from Nous to our session/request_permission
  if (msg.id !== undefined && msg.method === undefined && waitingPerms.has(msg.id)) {{
    const cb = waitingPerms.get(msg.id);
    waitingPerms.delete(msg.id);
    cb(msg.result);
    return;
  }}

  if (msg.method === 'initialize') {{
    // Exact live-verified handshake from claude-agent-acp 0.115.1 with clientCapabilities {{}}
    send({{
      jsonrpc: '2.0',
      id: msg.id,
      result: {{
        protocolVersion: 1,
        agentInfo: {{ name: 'claude-agent-acp', version: '0.115.1' }},
        agentCapabilities: {{
          loadSession: true,
          sessionCapabilities: {{
            resume: {{}},
            fork: {{}},
            list: {{}},
            close: {{}},
          }},
          auth: {{ logout: {{}}, status: {{}} }},
        }},
        authMethods: [],
      }},
    }});
    return;
  }}

  if (msg.method === 'session/new') {{
    if (MODE === 'auth_error_plain') {{
      send({{
        jsonrpc: '2.0',
        id: msg.id,
        error: {{ code: -32000, message: 'Authentication required' }},
      }});
      return;
    }}
    if (MODE === 'auth_error_hide_signed_out') {{
      send({{
        jsonrpc: '2.0',
        id: msg.id,
        error: {{
          code: -32000,
          message: 'Sign in with an API key or a Console account to use this integration.',
        }},
      }});
      return;
    }}
    if (MODE === 'auth_error_subscription') {{
      send({{
        jsonrpc: '2.0',
        id: msg.id,
        error: {{
          code: -32000,
          message: 'This integration does not support using claude.ai subscriptions.',
          data: {{ reason: 'claude_subscription_not_supported' }},
        }},
      }});
      return;
    }}
    if (MODE === 'auth_error_org_pin') {{
      send({{
        jsonrpc: '2.0',
        id: msg.id,
        error: {{
          code: -32000,
          message: 'Organization pin mismatch',
          data: {{ startupFailureReason: 'org_pin_mismatch' }},
        }},
      }});
      return;
    }}
    send({{
      jsonrpc: '2.0',
      id: msg.id,
      result: {{
        sessionId: pendingSessionId,
        modes: {{
          currentModeId: 'default',
          availableModes: [
            {{ id: 'default', name: 'Default' }},
            {{ id: 'acceptEdits', name: 'Accept Edits' }},
            {{ id: 'plan', name: 'Plan Mode' }},
            {{ id: 'bypassPermissions', name: 'Bypass Permissions' }},
          ],
        }},
        configOptions: [
          {{
            id: 'mode',
            name: 'Mode',
            category: 'mode',
            type: 'select',
            currentValue: 'default',
            options: [
              {{ value: 'default', name: 'Default' }},
              {{ value: 'acceptEdits', name: 'Accept Edits' }},
              {{ value: 'plan', name: 'Plan Mode' }},
              {{ value: 'bypassPermissions', name: 'Bypass Permissions' }},
            ],
          }},
          {{
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: 'default',
            options: [
              {{ value: 'default', name: 'Default' }},
              {{ value: 'sonnet', name: 'Sonnet' }},
              {{ value: 'opus[1m]', name: 'Opus 1M' }},
              {{ value: 'claude-sonnet-4-5@20250929', name: 'Sonnet Vertex' }},
            ],
          }},
        ],
      }},
    }});
    return;
  }}

  if (msg.method === 'session/set_mode' || msg.method === 'session/set_config_option') {{
    send({{ jsonrpc: '2.0', id: msg.id, result: {{}} }});
    return;
  }}

  if (msg.method === 'session/load') {{
    const sid = msg.params?.sessionId || pendingSessionId;
    if (MODE === 'resume_auth_error') {{
      send({{
        jsonrpc: '2.0',
        id: msg.id,
        error: {{
          code: -32000,
          message: 'This integration does not support using claude.ai subscriptions.',
          data: {{ reason: 'claude_subscription_not_supported' }},
        }},
      }});
      return;
    }}
    send({{
      jsonrpc: '2.0',
      method: 'session/update',
      params: {{
        sessionId: sid,
        update: {{
          sessionUpdate: 'user_message_chunk',
          content: {{ type: 'text', text: 'replayed user question' }},
        }},
      }},
    }});
    send({{
      jsonrpc: '2.0',
      method: 'session/update',
      params: {{
        sessionId: sid,
        update: {{
          sessionUpdate: 'agent_message_chunk',
          content: {{ type: 'text', text: 'replayed claude answer' }},
        }},
      }},
    }});
    send({{
      jsonrpc: '2.0',
      method: 'session/update',
      params: {{
        sessionId: sid,
        update: {{
          sessionUpdate: 'tool_call',
          toolCallId: 'replay-tool-1',
          title: 'Read README.md',
          kind: 'read',
          status: 'completed',
        }},
      }},
    }});
    const resumedMode = MODE === 'resume_bypass' ? 'bypassPermissions' : 'default';
    send({{
      jsonrpc: '2.0',
      id: msg.id,
      result: {{
        sessionId: sid,
        modes: {{
          currentModeId: resumedMode,
          availableModes: [
            {{ id: 'default', name: 'Default' }},
            {{ id: 'acceptEdits', name: 'Accept Edits' }},
            {{ id: 'plan', name: 'Plan Mode' }},
            {{ id: 'bypassPermissions', name: 'Bypass Permissions' }},
          ],
        }},
        configOptions: [
          {{
            id: 'mode',
            name: 'Mode',
            category: 'mode',
            type: 'select',
            currentValue: resumedMode,
            options: [
              {{ value: 'default', name: 'Default' }},
              {{ value: 'acceptEdits', name: 'Accept Edits' }},
              {{ value: 'plan', name: 'Plan Mode' }},
              {{ value: 'bypassPermissions', name: 'Bypass Permissions' }},
            ],
          }},
          {{
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: 'default',
            options: [
              {{ value: 'default', name: 'Default' }},
              {{ value: 'sonnet', name: 'Sonnet' }},
            ],
          }},
        ],
      }},
    }});
    return;
  }}

  if (msg.method === 'session/prompt') {{
    pendingPromptId = msg.id;
    const sid = msg.params?.sessionId || pendingSessionId;
    if (MODE === 'auth_error_on_prompt') {{
      send({{
        jsonrpc: '2.0',
        id: msg.id,
        error: {{ code: -32000, message: 'Authentication required' }},
      }});
      return;
    }}
    if (MODE === 'slow_turn') {{
      setTimeout(() => {{
        send({{
          jsonrpc: '2.0',
          method: 'session/update',
          params: {{
            sessionId: sid,
            update: {{
              sessionUpdate: 'agent_message_chunk',
              content: {{ type: 'text', text: 'slow-turn-completed' }},
            }},
          }},
        }});
        send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
      }}, 250);
      return;
    }}
    if (MODE === 'perm_pathless') {{
      const pid = nextPermId++;
      waitingPerms.set(pid, (res) => {{
        log({{ permDecision: res }});
        send({{
          jsonrpc: '2.0',
          method: 'session/update',
          params: {{
            sessionId: sid,
            update: {{
              sessionUpdate: 'agent_message_chunk',
              content: {{ type: 'text', text: 'perm-done' }},
            }},
          }},
        }});
        send({{ jsonrpc: '2.0', id: pendingPromptId, result: {{ stopReason: 'end_turn' }} }});
      }});
      send({{
        jsonrpc: '2.0',
        id: pid,
        method: 'session/request_permission',
        params: {{
          sessionId: sid,
          toolCall: {{
            toolCallId: 'bash-1',
            title: 'Run shell command',
            kind: 'execute',
            rawInput: {{ command: 'echo hello' }},
          }},
          options: [
            {{ optionId: 'allow-once', name: 'Allow', kind: 'allow_once' }},
            {{ optionId: 'allow-with-updates', name: 'Always Allow', kind: 'allow_always' }},
            {{ optionId: 'reject', name: 'Reject', kind: 'reject_once' }},
          ],
        }},
      }});
      return;
    }}
    if (MODE === 'perm_inside_workspace') {{
      const pid = nextPermId++;
      waitingPerms.set(pid, (res) => {{
        log({{ permDecision: res }});
        send({{ jsonrpc: '2.0', id: pendingPromptId, result: {{ stopReason: 'end_turn' }} }});
      }});
      send({{
        jsonrpc: '2.0',
        id: pid,
        method: 'session/request_permission',
        params: {{
          sessionId: sid,
          toolCall: {{
            toolCallId: 'read-1',
            title: 'Read file',
            kind: 'read',
            locations: [{{ path: 'README.md' }}],
          }},
          options: [
            {{ optionId: 'allow-with-updates', name: 'Always Allow', kind: 'allow_always' }},
            {{ optionId: 'allow-once', name: 'Allow', kind: 'allow_once' }},
            {{ optionId: 'reject', name: 'Reject', kind: 'reject_once' }},
          ],
        }},
      }});
      return;
    }}
    if (MODE === 'perm_only_allow_always') {{
      const pid = nextPermId++;
      waitingPerms.set(pid, (res) => {{
        log({{ permDecision: res }});
        send({{ jsonrpc: '2.0', id: pendingPromptId, result: {{ stopReason: 'end_turn' }} }});
      }});
      send({{
        jsonrpc: '2.0',
        id: pid,
        method: 'session/request_permission',
        params: {{
          sessionId: sid,
          toolCall: {{
            toolCallId: 'edit-1',
            title: 'Edit file',
            kind: 'edit',
            locations: [{{ path: 'README.md' }}],
          }},
          options: [
            {{ optionId: 'allow-with-updates', name: 'Always Allow', kind: 'allow_always' }},
            {{ optionId: 'reject', name: 'Reject', kind: 'reject_once' }},
          ],
        }},
      }});
      return;
    }}
    send({{
      jsonrpc: '2.0',
      method: 'session/update',
      params: {{
        sessionId: sid,
        update: {{
          sessionUpdate: 'agent_message_chunk',
          content: {{ type: 'text', text: 'claude-mock-reply' }},
        }},
      }},
    }});
    send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
  }}
}});
"#,
        mode_json = serde_json::to_string(mode).unwrap(),
        log_json = serde_json::to_string(&log_path.to_string_lossy().to_string()).unwrap(),
        env_json = serde_json::to_string(&env_dump_path.to_string_lossy().to_string()).unwrap(),
        spawns_json = serde_json::to_string(&spawns_log_path.to_string_lossy().to_string()).unwrap(),
    );
    make_executable(&script_path, &body);
    script_path
}

fn read_spawns_log(dir: &Path, name: &str) -> Vec<Value> {
    let text = fs::read_to_string(dir.join(format!("{name}.spawns.jsonl"))).unwrap_or_default();
    text.lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .collect()
}

fn read_rpc_log(dir: &Path, name: &str) -> Vec<Value> {
    let text = fs::read_to_string(dir.join(format!("{name}.rpc.jsonl"))).unwrap_or_default();
    text.lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .collect()
}

fn read_env_dump(dir: &Path, name: &str) -> Value {
    let text = fs::read_to_string(dir.join(format!("{name}.env.json"))).unwrap_or_default();
    serde_json::from_str(&text).unwrap_or(Value::Null)
}

#[test]
fn claude_handshake_skips_auth_strips_bypass_permissions_and_applies_default_env_rules() {
    let _lock = env_lock();
    let dir = tempfile::tempdir().expect("tempdir");
    let workspace = dir.path().join("workspace");
    fs::create_dir_all(&workspace).expect("mkdir workspace");
    let app_data = dir.path().join("appdata");
    let (server, token) = start_mock_authority();
    write_handoff_file(&app_data, server.addr, &token);

    let mock_claude = write_mock_claude_cli(dir.path());
    let mock_adapter = write_mock_claude_adapter(dir.path(), "mock-claude-ok", "ok");

    let mut env = EnvGuard::new();
    env.set("HOME", Some(app_data.to_str().unwrap()));
    env.set("LOCALAPPDATA", None);
    env.set("NOUS_HARNESS", Some("claude-code"));
    env.set("NOUS_HARNESS_CWD", Some(workspace.to_str().unwrap()));
    env.set("CLAUDE_CODE_EXECUTABLE", Some(mock_claude.to_str().unwrap()));
    // Inherited Anthropic keys MUST be scrubbed in default mode, while OAuth token + Bedrock/Vertex pass through.
    env.set("ANTHROPIC_API_KEY", Some("test-inherited-anthropic-must-scrub"));
    env.set("ANTHROPIC_AUTH_TOKEN", Some("test-inherited-auth-must-scrub"));
    env.set("CLAUDE_CODE_OAUTH_TOKEN", Some("oauth-user-login-passthrough"));
    env.set("CLAUDE_CONFIG_DIR", Some("/tmp/custom-claude-config"));
    env.set("CLAUDE_CODE_USE_BEDROCK", Some("1"));
    env.set("CLAUDE_CODE_USE_VERTEX", Some("0"));
    env.set("AWS_REGION", Some("us-east-1"));
    env.set("ANTHROPIC_VERTEX_PROJECT_ID", Some("proj-vertex"));
    env.set("CLOUD_ML_REGION", Some("us-east5"));
    env.set("XAI_API_KEY", Some("test-other-grok-secret"));
    env.set("CURSOR_API_KEY", Some("test-other-cursor-secret"));
    env.set("GEMINI_API_KEY", Some("test-other-gemini-secret"));

    let settings_store = SettingsStore::new(dir.path().join("settings.json"));
    let mut global = GlobalSettings::default();
    let claude_cfg = global.providers.get_mut("claude-code").expect("claude-code");
    claude_cfg.binary_path = mock_adapter.to_string_lossy().into_owned();
    claude_cfg.claude_api_key_only = false;
    claude_cfg.api_key = SecretSetting::LiteralRef { configured: true };
    settings_store.save(&global).expect("save settings");

    // Even when a Nous keychain secret exists, default mode MUST NOT inject ANTHROPIC_API_KEY.
    let keychain = Arc::new(InMemoryKeychain::new());
    keychain
        .set(
            "claude-code",
            &SecretString::new("test-keychain-must-not-inject-999").unwrap(),
        )
        .expect("set keychain");

    let index_store = ThreadIndexStore::new(dir.path().join("acp-thread-index.json"));
    let runtime = AcpRuntime::with_stores(settings_store, index_store, keychain);

    let opened = runtime.open("us25-session-ok");
    assert!(opened.ok, "open failed: {opened:?}");
    let exec_id = opened.execution_id.clone().expect("execution_id");

    // Verify default spawn args (no --hide-claude-auth) and exact child env rules.
    let dump = read_env_dump(dir.path(), "mock-claude-ok");
    assert_eq!(dump["argv"], json!([]));
    assert!(dump["env"]["ANTHROPIC_API_KEY"].is_null());
    assert!(dump["env"]["ANTHROPIC_AUTH_TOKEN"].is_null());
    assert_eq!(dump["env"]["CLAUDE_CODE_OAUTH_TOKEN"], "oauth-user-login-passthrough");
    assert_eq!(dump["env"]["CLAUDE_CONFIG_DIR"], "/tmp/custom-claude-config");
    assert_eq!(dump["env"]["CLAUDE_CODE_USE_BEDROCK"], "1");
    assert_eq!(dump["env"]["CLAUDE_CODE_USE_VERTEX"], "0");
    assert_eq!(dump["env"]["AWS_REGION"], "us-east-1");
    assert_eq!(dump["env"]["ANTHROPIC_VERTEX_PROJECT_ID"], "proj-vertex");
    assert_eq!(dump["env"]["CLOUD_ML_REGION"], "us-east5");
    assert_eq!(
        dump["env"]["CLAUDE_CODE_EXECUTABLE"],
        mock_claude.to_string_lossy().as_ref()
    );
    assert_eq!(dump["env"]["CLAUDE_AGENT_ACP_PROTOCOL"], "v1");
    assert!(dump["env"]["XAI_API_KEY"].is_null());
    assert!(dump["env"]["CURSOR_API_KEY"].is_null());
    assert!(dump["env"]["GEMINI_API_KEY"].is_null());

    // Verify AuthChoice::Skip (zero `authenticate` RPC) and zero `session/fork`.
    let rpc = read_rpc_log(dir.path(), "mock-claude-ok");
    let methods: Vec<&str> = rpc
        .iter()
        .filter_map(|m| m.get("method").and_then(Value::as_str))
        .collect();
    assert!(methods.contains(&"initialize"));
    assert!(methods.contains(&"session/new"));
    assert!(!methods.contains(&"authenticate"));
    assert!(!methods.contains(&"session/fork"));

    // Verify `bypassPermissions` is stripped from mode configOptions and rejected on set_option.
    let threads = runtime.threads();
    assert_eq!(threads.len(), 1);
    assert_eq!(threads[0].harness, "claude-code");
    let mode_opt = threads[0]
        .config_options
        .iter()
        .find(|opt| opt.id == "mode")
        .expect("mode option");
    let mode_ids: Vec<&str> = mode_opt.options.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(mode_ids, vec!["default", "acceptEdits", "plan"]);
    assert!(!mode_ids.contains(&"bypassPermissions"));

    let rejected_bypass = runtime.set_option(&exec_id, "mode", "bypassPermissions");
    assert!(!rejected_bypass.ok);
    assert_eq!(rejected_bypass.reason.as_deref(), Some("model_rejected"));

    let accepted_plan = runtime.set_option(&exec_id, "mode", "plan");
    assert!(accepted_plan.ok, "plan mode failed: {accepted_plan:?}");

    let accepted_model = runtime.set_option(&exec_id, "model", "opus[1m]");
    assert!(accepted_model.ok, "model switch failed: {accepted_model:?}");

    let turn = runtime.prompt(&exec_id, "hello mock claude");
    assert!(turn.ok, "prompt failed: {turn:?}");
    let rpc_after = read_rpc_log(dir.path(), "mock-claude-ok");
    assert!(
        !rpc_after
            .iter()
            .any(|m| m.get("method").and_then(Value::as_str) == Some("session/fork")),
        "session/fork must never be called (#1749)"
    );

    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[test]
fn claude_session_new_auth_errors_map_to_auth_required() {
    let _lock = env_lock();
    let dir = tempfile::tempdir().expect("tempdir");
    let workspace = dir.path().join("workspace");
    fs::create_dir_all(&workspace).expect("mkdir workspace");
    let app_data = dir.path().join("appdata");
    let (server, token) = start_mock_authority();
    write_handoff_file(&app_data, server.addr, &token);

    let mock_claude = write_mock_claude_cli(dir.path());
    let mut env = EnvGuard::new();
    env.set("HOME", Some(app_data.to_str().unwrap()));
    env.set("LOCALAPPDATA", None);
    env.set("NOUS_HARNESS", Some("claude-code"));
    env.set("NOUS_HARNESS_CWD", Some(workspace.to_str().unwrap()));
    env.set("CLAUDE_CODE_EXECUTABLE", Some(mock_claude.to_str().unwrap()));

    for (name, mode, api_key_only) in [
        ("mock-claude-auth-plain", "auth_error_plain", false),
        ("mock-claude-auth-sub", "auth_error_subscription", true),
    ] {
        let adapter = write_mock_claude_adapter(dir.path(), name, mode);
        let settings_store = SettingsStore::new(dir.path().join(format!("{name}.settings.json")));
        let mut global = GlobalSettings::default();
        let cfg = global.providers.get_mut("claude-code").expect("claude-code");
        cfg.binary_path = adapter.to_string_lossy().into_owned();
        cfg.claude_api_key_only = api_key_only;
        settings_store.save(&global).expect("save");

        let index_store = ThreadIndexStore::new(dir.path().join(format!("{name}.index.json")));
        let keychain = Arc::new(InMemoryKeychain::new());
        let runtime = AcpRuntime::with_stores(settings_store, index_store, keychain);

        let opened = runtime.open("us25-auth-err");
        assert!(!opened.ok, "{name} should fail");
        assert_eq!(opened.reason.as_deref(), Some("auth_required"), "{name}");

        if api_key_only {
            let dump = read_env_dump(dir.path(), name);
            assert_eq!(dump["argv"], json!(["--hide-claude-auth"]));
        }
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }
}

#[test]
fn claude_permissions_strip_allow_always_and_never_auto_select_it() {
    let _lock = env_lock();
    let dir = tempfile::tempdir().expect("tempdir");
    let workspace = dir.path().join("workspace");
    fs::create_dir_all(&workspace).expect("mkdir workspace");
    fs::write(workspace.join("README.md"), "# test\n").expect("write readme");
    let app_data = dir.path().join("appdata");
    let (server, token) = start_mock_authority();
    write_handoff_file(&app_data, server.addr, &token);

    let mock_claude = write_mock_claude_cli(dir.path());
    let mut env = EnvGuard::new();
    env.set("HOME", Some(app_data.to_str().unwrap()));
    env.set("LOCALAPPDATA", None);
    env.set("NOUS_HARNESS", Some("claude-code"));
    env.set("NOUS_HARNESS_CWD", Some(workspace.to_str().unwrap()));
    env.set("CLAUDE_CODE_EXECUTABLE", Some(mock_claude.to_str().unwrap()));

    // 1. Pathless bash command -> AskUser; allow_always stripped from pending options & rejected.
    {
        let adapter = write_mock_claude_adapter(dir.path(), "mock-claude-perm-ask", "perm_pathless");
        let settings_store = SettingsStore::new(dir.path().join("perm-ask.settings.json"));
        let mut global = GlobalSettings::default();
        global.providers.get_mut("claude-code").unwrap().binary_path =
            adapter.to_string_lossy().into_owned();
        settings_store.save(&global).expect("save");
        let runtime = AcpRuntime::with_stores(
            settings_store,
            ThreadIndexStore::new(dir.path().join("perm-ask.index.json")),
            Arc::new(InMemoryKeychain::new()),
        );
        let opened = runtime.open("us25-perm-ask");
        assert!(opened.ok, "{opened:?}");
        let exec_id = opened.execution_id.unwrap();

        let rt_bg = Arc::clone(&runtime);
        let exec_bg = exec_id.clone();
        let prompt_thread = std::thread::spawn(move || rt_bg.prompt(&exec_bg, "run echo"));

        let pending = loop {
            let list = runtime.pending_permissions(Some(&exec_id));
            if !list.is_empty() {
                break list;
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        assert_eq!(pending.len(), 1);
        let opt_ids: Vec<&str> = pending[0]
            .options
            .iter()
            .map(|o| o.option_id.as_str())
            .collect();
        assert_eq!(opt_ids, vec!["allow-once", "reject"]);
        assert!(!opt_ids.contains(&"allow-with-updates"));

        // Trying to pass the stripped allow_always optionId is refused.
        let bad = runtime.respond_permission(&pending[0].request_id, "allow-with-updates", false);
        assert!(!bad.ok);
        assert_eq!(bad.reason.as_deref(), Some("invalid_option"));

        // Answering with allow-once succeeds.
        let good = runtime.respond_permission(&pending[0].request_id, "allow-once", false);
        assert!(good.ok, "{good:?}");
        let prompt_res = prompt_thread.join().expect("join");
        assert!(prompt_res.ok, "{prompt_res:?}");

        let rpc = read_rpc_log(dir.path(), "mock-claude-perm-ask");
        let decision = rpc
            .iter()
            .find_map(|entry| entry.get("permDecision"))
            .expect("permDecision");
        assert_eq!(decision["outcome"]["outcome"], "selected");
        assert_eq!(decision["outcome"]["optionId"], "allow-once");
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    // 2. Inside-workspace read with allow_always listed FIRST -> auto-allow picks `allow-once`.
    {
        let adapter =
            write_mock_claude_adapter(dir.path(), "mock-claude-perm-ws", "perm_inside_workspace");
        let settings_store = SettingsStore::new(dir.path().join("perm-ws.settings.json"));
        let mut global = GlobalSettings::default();
        global.providers.get_mut("claude-code").unwrap().binary_path =
            adapter.to_string_lossy().into_owned();
        settings_store.save(&global).expect("save");
        let runtime = AcpRuntime::with_stores(
            settings_store,
            ThreadIndexStore::new(dir.path().join("perm-ws.index.json")),
            Arc::new(InMemoryKeychain::new()),
        );
        let opened = runtime.open("us25-perm-ws");
        assert!(opened.ok, "{opened:?}");
        let exec_id = opened.execution_id.unwrap();
        let prompt_res = runtime.prompt(&exec_id, "read readme");
        assert!(prompt_res.ok, "{prompt_res:?}");

        let rpc = read_rpc_log(dir.path(), "mock-claude-perm-ws");
        let decision = rpc
            .iter()
            .find_map(|entry| entry.get("permDecision"))
            .expect("permDecision");
        assert_eq!(decision["outcome"]["outcome"], "selected");
        assert_eq!(decision["outcome"]["optionId"], "allow-once");
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    // 3. Inside-workspace edit where harness offers ONLY `allow_always` + `reject` -> fails closed (`cancelled`).
    {
        let adapter = write_mock_claude_adapter(
            dir.path(),
            "mock-claude-perm-always-only",
            "perm_only_allow_always",
        );
        let settings_store = SettingsStore::new(dir.path().join("perm-ao.settings.json"));
        let mut global = GlobalSettings::default();
        global.providers.get_mut("claude-code").unwrap().binary_path =
            adapter.to_string_lossy().into_owned();
        settings_store.save(&global).expect("save");
        let runtime = AcpRuntime::with_stores(
            settings_store,
            ThreadIndexStore::new(dir.path().join("perm-ao.index.json")),
            Arc::new(InMemoryKeychain::new()),
        );
        let opened = runtime.open("us25-perm-ao");
        assert!(opened.ok, "{opened:?}");
        let exec_id = opened.execution_id.unwrap();
        let prompt_res = runtime.prompt(&exec_id, "edit readme");
        assert!(prompt_res.ok, "{prompt_res:?}");

        let rpc = read_rpc_log(dir.path(), "mock-claude-perm-always-only");
        let decision = rpc
            .iter()
            .find_map(|entry| entry.get("permDecision"))
            .expect("permDecision");
        assert_eq!(decision["outcome"]["outcome"], "cancelled");
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }
}

#[test]
fn claude_env_spec_api_key_only_cross_harness_isolation_and_missing_cli() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mock_claude = write_mock_claude_cli(dir.path());
    let fake_adapter = dir.path().join("claude-agent-acp");
    let fake_other = dir.path().join("other-cli");
    let cwd = dir.path();

    let keychain = InMemoryKeychain::new();
    keychain
        .set(
            "claude-code",
            &SecretString::new("test-keychain-anthropic-secret-123456").unwrap(),
        )
        .expect("set claude key");

    // 1. Default mode: scrubs ANTHROPIC_API_KEY & ANTHROPIC_AUTH_TOKEN, never injects keychain
    //    secret, passes CLAUDE_CODE_OAUTH_TOKEN and Bedrock/Vertex vars through, no --hide-claude-auth.
    let default_cfg = ProviderSettings::default_for("claude-code");
    let (default_spec, default_cred) = build_harness_spawn_spec(
        "claude-code",
        &fake_adapter,
        cwd,
        &default_cfg,
        true,
        Some(true),
        &keychain,
        |k| match k {
            "CLAUDE_CODE_EXECUTABLE" => Some(mock_claude.to_string_lossy().into_owned()),
            "ANTHROPIC_API_KEY" => Some("test-inherited-anthropic-999999".into()),
            "ANTHROPIC_AUTH_TOKEN" => Some("test-inherited-auth-999999".into()),
            "CLAUDE_CODE_OAUTH_TOKEN" => Some("oauth-token-123".into()),
            _ => None,
        },
    )
    .expect("default spec");
    assert!(default_spec.args.is_empty());
    assert!(default_spec.env_remove.iter().any(|k| k == "ANTHROPIC_API_KEY"));
    assert!(default_spec
        .env_remove
        .iter()
        .any(|k| k == "ANTHROPIC_AUTH_TOKEN"));
    assert!(
        !default_spec
            .env_remove
            .iter()
            .any(|k| k == "CLAUDE_CODE_OAUTH_TOKEN"),
        "default mode must pass CLAUDE_CODE_OAUTH_TOKEN through"
    );
    for passthrough in [
        "CLAUDE_CONFIG_DIR",
        "CLAUDE_CODE_USE_BEDROCK",
        "CLAUDE_CODE_USE_VERTEX",
        "AWS_REGION",
        "ANTHROPIC_VERTEX_PROJECT_ID",
        "CLOUD_ML_REGION",
    ] {
        assert!(!default_spec.env_remove.iter().any(|k| k == passthrough));
    }
    assert!(!default_spec.injected_env_keys().contains(&"ANTHROPIC_API_KEY"));
    assert_eq!(
        default_spec.non_secret_env_value("CLAUDE_CODE_EXECUTABLE"),
        Some(mock_claude.to_string_lossy().as_ref())
    );
    assert_eq!(
        default_spec.non_secret_env_value("CLAUDE_AGENT_ACP_PROTOCOL"),
        Some("v1")
    );
    assert_eq!(default_cred.active_source, ActiveSource::CliLogin);
    assert!(default_cred.keychain_configured);

    // 2. API-key-only mode WITH Nous secret -> adds `--hide-claude-auth`, removes
    //    `CLAUDE_CODE_OAUTH_TOKEN`, and injects `ANTHROPIC_API_KEY`.
    let mut api_only_cfg = ProviderSettings::default_for("claude-code");
    api_only_cfg.claude_api_key_only = true;
    api_only_cfg.api_key = SecretSetting::LiteralRef { configured: true };
    let (api_spec, api_cred) = build_harness_spawn_spec(
        "claude-code",
        &fake_adapter,
        cwd,
        &api_only_cfg,
        true,
        Some(true),
        &keychain,
        |k| match k {
            "CLAUDE_CODE_EXECUTABLE" => Some(mock_claude.to_string_lossy().into_owned()),
            _ => None,
        },
    )
    .expect("api-only spec");
    assert_eq!(api_spec.args, vec!["--hide-claude-auth".to_string()]);
    assert!(api_spec.env_remove.iter().any(|k| k == "ANTHROPIC_API_KEY"));
    assert!(api_spec
        .env_remove
        .iter()
        .any(|k| k == "ANTHROPIC_AUTH_TOKEN"));
    assert!(api_spec
        .env_remove
        .iter()
        .any(|k| k == "CLAUDE_CODE_OAUTH_TOKEN"));
    assert!(api_spec.injected_env_keys().contains(&"ANTHROPIC_API_KEY"));
    assert_eq!(api_cred.active_source, ActiveSource::Keychain);

    // 3. API-key-only mode WITHOUT any Nous secret -> does NOT inject `ANTHROPIC_API_KEY`,
    //    and active_source is `None` (never `CliLogin`).
    let empty_kc = InMemoryKeychain::new();
    let (no_secret_spec, no_secret_cred) = build_harness_spawn_spec(
        "claude-code",
        &fake_adapter,
        cwd,
        &api_only_cfg,
        true,
        Some(true),
        &empty_kc,
        |k| match k {
            "CLAUDE_CODE_EXECUTABLE" => Some(mock_claude.to_string_lossy().into_owned()),
            _ => None,
        },
    )
    .expect("api-only without secret");
    assert!(!no_secret_spec
        .injected_env_keys()
        .contains(&"ANTHROPIC_API_KEY"));
    assert_eq!(no_secret_cred.active_source, ActiveSource::None);
    let _ = resolve_provider_credential("claude-code", &api_only_cfg, true, Some(true), &empty_kc, |_| None);

    // 4. Missing `claude` executable fails with `claude_cli_missing`.
    let missing_err = build_harness_spawn_spec(
        "claude-code",
        &fake_adapter,
        cwd,
        &default_cfg,
        true,
        None,
        &empty_kc,
        |_| None,
    )
    .expect_err("missing claude binary must fail");
    assert_eq!(missing_err, "claude_cli_missing");

    // 5. Other harnesses (`grok-build`, `cursor-agent`, `agy`) and K2 worker MUST strip all
    //    three Anthropic vars (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`).
    for other in ["grok-build", "cursor-agent", "agy"] {
        let cfg = ProviderSettings::default_for(other);
        let (spec, _) = build_harness_spawn_spec(
            other,
            &fake_other,
            cwd,
            &cfg,
            true,
            Some(true),
            &empty_kc,
            |_| None,
        )
        .expect("other harness spec");
        for anthropic_var in [
            "ANTHROPIC_API_KEY",
            "ANTHROPIC_AUTH_TOKEN",
            "CLAUDE_CODE_OAUTH_TOKEN",
        ] {
            assert!(
                spec.env_remove.iter().any(|k| k == anthropic_var),
                "{other} must strip {anthropic_var}"
            );
            assert!(
                !spec.injected_env_keys().contains(&anthropic_var),
                "{other} must never inject {anthropic_var}"
            );
        }
    }

    let jev_cfg = ProviderSettings::default_for("jev");
    let (k2_spec, _) = build_k2_worker_spawn_spec(
        cwd,
        "nous",
        "holder-1",
        &jev_cfg,
        true,
        &empty_kc,
        |_| None,
    )
    .expect("k2 spec");
    for anthropic_var in [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN",
    ] {
        assert!(
            k2_spec.env_remove.iter().any(|k| k == anthropic_var),
            "K2 worker must strip {anthropic_var}"
        );
    }
}

#[test]
fn claude_is_held_from_auto_fallback_and_supports_cold_restart_session_load_replay_filtering() {
    assert!(HELD_FALLBACK_HARNESSES.contains(&"claude-code"));
    let defaults = GlobalSettings::default();
    let configured = vec![
        "claude-code".to_string(),
        "grok-build".to_string(),
        "cursor-agent".to_string(),
        "agy".to_string(),
    ];
    let readiness = BTreeMap::from([
        ("claude-code".to_string(), Some(true)),
        ("grok-build".to_string(), Some(true)),
        ("cursor-agent".to_string(), Some(true)),
        ("agy".to_string(), Some(true)),
    ]);
    assert_eq!(
        compute_effective_fallback_order(&configured, &defaults.providers, &readiness),
        vec!["cursor-agent".to_string(), "agy".to_string()]
    );

    // Cold-restart `session/load` replay filtering on `claude-code`:
    let _lock = env_lock();
    let dir = tempfile::tempdir().expect("tempdir");
    let workspace = dir.path().join("workspace");
    fs::create_dir_all(&workspace).expect("mkdir workspace");
    let app_data = dir.path().join("appdata");
    let (server, token) = start_mock_authority();
    write_handoff_file(&app_data, server.addr, &token);

    let mock_claude = write_mock_claude_cli(dir.path());
    let adapter = write_mock_claude_adapter(dir.path(), "mock-claude-resume", "ok");

    let mut env = EnvGuard::new();
    env.set("HOME", Some(app_data.to_str().unwrap()));
    env.set("LOCALAPPDATA", None);
    env.set("NOUS_HARNESS", Some("claude-code"));
    env.set("NOUS_HARNESS_CWD", Some(workspace.to_str().unwrap()));
    env.set("CLAUDE_CODE_EXECUTABLE", Some(mock_claude.to_str().unwrap()));

    let settings_store = SettingsStore::new(dir.path().join("resume.settings.json"));
    let mut global = GlobalSettings::default();
    global.providers.get_mut("claude-code").unwrap().binary_path =
        adapter.to_string_lossy().into_owned();
    settings_store.save(&global).expect("save");

    let index_path = dir.path().join("resume.index.json");
    let index_store = ThreadIndexStore::new(index_path);
    assert_eq!(safe_persisted_thread_title("claude-code"), "Claude session");
    index_store
        .upsert(ResumableThreadRow {
            execution_id: "desktop.exec.claude.prior".into(),
            harness: "claude-code".into(),
            acp_session_id: "claude-sess-001".into(),
            cwd_digest: compute_cwd_digest(&workspace),
            title: safe_persisted_thread_title("claude-code"),
            status: "waiting".into(),
            base_sha: None,
            head_sha: None,
            selected_model: None,
            selected_options: std::collections::BTreeMap::new(),
            active_source: ActiveSource::CliLogin,
            updated_at: now_iso8601_utc(),
        })
        .expect("upsert");

    let runtime = AcpRuntime::with_stores(
        settings_store,
        index_store,
        Arc::new(InMemoryKeychain::new()),
    );
    let resumed = runtime.resume("desktop.exec.claude.prior");
    assert!(resumed.ok, "resume failed: {resumed:?}");

    let threads = runtime.threads();
    assert_eq!(threads.len(), 1);
    assert_eq!(threads[0].harness, "claude-code");
    assert!(threads[0]
        .messages
        .iter()
        .any(|m| m.role == "agent" && m.text.contains("replayed claude answer")));

    // Wait briefly for async HTTP activity posts, then assert ONLY session_resumed (zero replay dupes).
    std::thread::sleep(Duration::from_millis(150));
    let recorded = server.activities.lock().unwrap();
    let names: Vec<&str> = recorded
        .iter()
        .filter_map(|a| a.body.get("activity").and_then(Value::as_str))
        .collect();
    assert!(
        names.contains(&"session_resumed"),
        "expected session_resumed, got {names:?}"
    );
    assert!(
        !names.contains(&"tool_completed"),
        "replayed tool_call during session/load must not emit durable tool_completed: {names:?}"
    );
    assert!(
        !names.contains(&"turn_completed"),
        "replayed messages during session/load must not emit durable turn_completed: {names:?}"
    );
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[test]
fn claude_respawns_child_when_api_key_only_or_secret_changes_without_killing_running_turn() {
    let _lock = env_lock();
    let dir = tempfile::tempdir().expect("tempdir");
    let workspace = dir.path().join("workspace");
    fs::create_dir_all(&workspace).expect("mkdir workspace");
    let app_data = dir.path().join("appdata");
    let (server, token) = start_mock_authority();
    write_handoff_file(&app_data, server.addr, &token);

    let mock_claude = write_mock_claude_cli(dir.path());
    let adapter = write_mock_claude_adapter(dir.path(), "mock-claude-respawn", "slow_turn");

    let mut env = EnvGuard::new();
    env.set("HOME", Some(app_data.to_str().unwrap()));
    env.set("LOCALAPPDATA", None);
    env.set("NOUS_HARNESS", Some("claude-code"));
    env.set("NOUS_HARNESS_CWD", Some(workspace.to_str().unwrap()));
    env.set("CLAUDE_CODE_EXECUTABLE", Some(mock_claude.to_str().unwrap()));
    env.set("ANTHROPIC_API_KEY", None);
    env.set("ANTHROPIC_AUTH_TOKEN", None);
    env.set("CLAUDE_CODE_OAUTH_TOKEN", Some("oauth-user-login-passthrough"));

    let settings_store = SettingsStore::new(dir.path().join("respawn.settings.json"));
    let mut global = GlobalSettings::default();
    let cfg = global.providers.get_mut("claude-code").unwrap();
    cfg.binary_path = adapter.to_string_lossy().into_owned();
    cfg.claude_api_key_only = false;
    settings_store.save(&global).expect("save");

    let runtime = AcpRuntime::with_stores(
        settings_store,
        ThreadIndexStore::new(dir.path().join("respawn.index.json")),
        Arc::new(InMemoryKeychain::new()),
    );

    // 1. Open in default mode -> spawned without --hide-claude-auth, OAuth passed through, no API key.
    let first = runtime.open("us25-respawn-1");
    assert!(first.ok, "first open failed: {first:?}");
    let exec_1 = first.execution_id.unwrap();
    let spawns_1 = read_spawns_log(dir.path(), "mock-claude-respawn");
    assert_eq!(spawns_1.len(), 1);
    assert_eq!(spawns_1[0]["argv"], json!([]));
    assert!(spawns_1[0]["env"]["ANTHROPIC_API_KEY"].is_null());
    assert_eq!(
        spawns_1[0]["env"]["CLAUDE_CODE_OAUTH_TOKEN"],
        "oauth-user-login-passthrough"
    );

    // 2. While a turn is RUNNING, toggling claudeApiKeyOnly + saving a secret MUST NOT kill the turn.
    let rt_bg = Arc::clone(&runtime);
    let exec_bg = exec_1.clone();
    let turn_handle = std::thread::spawn(move || rt_bg.prompt(&exec_bg, "in-flight turn"));
    std::thread::sleep(Duration::from_millis(60));

    let mut providers_patch = BTreeMap::new();
    providers_patch.insert(
        "claude-code".to_string(),
        ProviderSettingsPatch {
            claude_api_key_only: Some(true),
            ..Default::default()
        },
    );
    settings_update_impl(
        &runtime,
        SettingsUpdateInput {
            providers: providers_patch,
            ..Default::default()
        },
    )
    .expect("settings_update_impl");
    secret_set_impl(&runtime, "claude-code", "test-api-only-key-respawn-01")
        .expect("secret_set_impl");

    // In-flight turn must still succeed without being killed mid-flight.
    let turn_reply = turn_handle.join().expect("join turn");
    assert!(
        turn_reply.ok,
        "running turn must not be killed when settings change: {turn_reply:?}"
    );
    assert_eq!(
        read_spawns_log(dir.path(), "mock-claude-respawn").len(),
        1,
        "child must not respawn while a turn is running"
    );

    // 3. Now idle: next `open()` MUST respawn with `--hide-claude-auth`, `ANTHROPIC_API_KEY`
    //    injected, and `CLAUDE_CODE_OAUTH_TOKEN` scrubbed.
    let second = runtime.open("us25-respawn-2");
    assert!(second.ok, "second open failed: {second:?}");
    let spawns_2 = read_spawns_log(dir.path(), "mock-claude-respawn");
    assert_eq!(spawns_2.len(), 2, "expected respawn after settings + secret change");
    assert_ne!(spawns_2[0]["pid"], spawns_2[1]["pid"]);
    assert_eq!(spawns_2[1]["argv"], json!(["--hide-claude-auth"]));
    assert_eq!(
        spawns_2[1]["env"]["ANTHROPIC_API_KEY"],
        "test-api-only-key-respawn-01"
    );
    assert!(
        spawns_2[1]["env"]["CLAUDE_CODE_OAUTH_TOKEN"].is_null(),
        "CLAUDE_CODE_OAUTH_TOKEN must be scrubbed in API-key-only mode"
    );

    // 4. Subsequent `open()` with no further change reuses the same child (no extra respawn).
    let third = runtime.open("us25-respawn-3");
    assert!(third.ok, "third open failed: {third:?}");
    assert_eq!(read_spawns_log(dir.path(), "mock-claude-respawn").len(), 2);

    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[test]
fn claude_resume_downgrades_bypass_mode_on_wire_and_maps_auth_required() {
    let _lock = env_lock();
    let dir = tempfile::tempdir().expect("tempdir");
    let workspace = dir.path().join("workspace");
    fs::create_dir_all(&workspace).expect("mkdir workspace");
    let app_data = dir.path().join("appdata");
    let (server, token) = start_mock_authority();
    write_handoff_file(&app_data, server.addr, &token);

    let mock_claude = write_mock_claude_cli(dir.path());
    let mut env = EnvGuard::new();
    env.set("HOME", Some(app_data.to_str().unwrap()));
    env.set("LOCALAPPDATA", None);
    env.set("NOUS_HARNESS", Some("claude-code"));
    env.set("NOUS_HARNESS_CWD", Some(workspace.to_str().unwrap()));
    env.set("CLAUDE_CODE_EXECUTABLE", Some(mock_claude.to_str().unwrap()));

    // 1. Resuming a transcript whose last mode was `bypassPermissions` MUST send
    //    `session/set_mode` -> `"default"` on the wire and strip `bypassPermissions` from options.
    {
        let adapter =
            write_mock_claude_adapter(dir.path(), "mock-claude-resume-bypass", "resume_bypass");
        let settings_store = SettingsStore::new(dir.path().join("rb.settings.json"));
        let mut global = GlobalSettings::default();
        global.providers.get_mut("claude-code").unwrap().binary_path =
            adapter.to_string_lossy().into_owned();
        settings_store.save(&global).expect("save");

        let index_store = ThreadIndexStore::new(dir.path().join("rb.index.json"));
        index_store
            .upsert(ResumableThreadRow {
                execution_id: "desktop.exec.claude.bypass".into(),
                harness: "claude-code".into(),
                acp_session_id: "claude-sess-bypass".into(),
                cwd_digest: compute_cwd_digest(&workspace),
                title: safe_persisted_thread_title("claude-code"),
                status: "waiting".into(),
                base_sha: None,
                head_sha: None,
                selected_model: None,
                selected_options: std::collections::BTreeMap::new(),
                active_source: ActiveSource::CliLogin,
                updated_at: now_iso8601_utc(),
            })
            .expect("upsert");

        let runtime = AcpRuntime::with_stores(
            settings_store,
            index_store,
            Arc::new(InMemoryKeychain::new()),
        );
        let resumed = runtime.resume("desktop.exec.claude.bypass");
        assert!(resumed.ok, "resume failed: {resumed:?}");

        let rpc = read_rpc_log(dir.path(), "mock-claude-resume-bypass");
        let set_mode_calls: Vec<&Value> = rpc
            .iter()
            .filter(|m| m.get("method").and_then(Value::as_str) == Some("session/set_mode"))
            .collect();
        assert_eq!(
            set_mode_calls.len(),
            1,
            "expected wire session/set_mode downgrade on resume"
        );
        assert_eq!(set_mode_calls[0]["params"]["sessionId"], "claude-sess-bypass");
        assert_eq!(set_mode_calls[0]["params"]["modeId"], "default");

        let threads = runtime.threads();
        let mode_opt = threads[0]
            .config_options
            .iter()
            .find(|opt| opt.id == "mode")
            .expect("mode option");
        let ids: Vec<&str> = mode_opt.options.iter().map(|c| c.id.as_str()).collect();
        assert!(!ids.contains(&"bypassPermissions"));
        assert_eq!(mode_opt.current_value.as_deref(), Some("default"));
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    // 2. `session/load` auth refusal maps to `auth_required`, not `resume_unavailable`.
    {
        let adapter =
            write_mock_claude_adapter(dir.path(), "mock-claude-resume-auth", "resume_auth_error");
        let settings_store = SettingsStore::new(dir.path().join("ra.settings.json"));
        let mut global = GlobalSettings::default();
        let cfg = global.providers.get_mut("claude-code").unwrap();
        cfg.binary_path = adapter.to_string_lossy().into_owned();
        cfg.claude_api_key_only = true;
        settings_store.save(&global).expect("save");

        let index_store = ThreadIndexStore::new(dir.path().join("ra.index.json"));
        index_store
            .upsert(ResumableThreadRow {
                execution_id: "desktop.exec.claude.ra".into(),
                harness: "claude-code".into(),
                acp_session_id: "claude-sess-ra".into(),
                cwd_digest: compute_cwd_digest(&workspace),
                title: safe_persisted_thread_title("claude-code"),
                status: "waiting".into(),
                base_sha: None,
                head_sha: None,
                selected_model: None,
                selected_options: std::collections::BTreeMap::new(),
                active_source: ActiveSource::Keychain,
                updated_at: now_iso8601_utc(),
            })
            .expect("upsert");

        let runtime = AcpRuntime::with_stores(
            settings_store,
            index_store,
            Arc::new(InMemoryKeychain::new()),
        );
        let resumed = runtime.resume("desktop.exec.claude.ra");
        assert!(!resumed.ok);
        assert_eq!(resumed.reason.as_deref(), Some("auth_required"));
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }
}

#[test]
fn claude_default_mode_prompt_auth_error_marks_signed_in_false_and_hide_signed_out_refuses_new() {
    let _lock = env_lock();
    let dir = tempfile::tempdir().expect("tempdir");
    let workspace = dir.path().join("workspace");
    fs::create_dir_all(&workspace).expect("mkdir workspace");
    let app_data = dir.path().join("appdata");
    let (server, token) = start_mock_authority();
    write_handoff_file(&app_data, server.addr, &token);

    let mock_claude = write_mock_claude_cli(dir.path());
    let mut env = EnvGuard::new();
    env.set("HOME", Some(app_data.to_str().unwrap()));
    env.set("LOCALAPPDATA", None);
    env.set("NOUS_HARNESS", Some("claude-code"));
    env.set("NOUS_HARNESS_CWD", Some(workspace.to_str().unwrap()));
    env.set("CLAUDE_CODE_EXECUTABLE", Some(mock_claude.to_str().unwrap()));

    // 1. Default mode (`claudeApiKeyOnly = false`): real `claude-agent-acp` succeeds on
    //    `session/new` when signed out and throws `-32000 Authentication required` on
    //    `session/prompt`. Readiness MUST flip to `signed_in == Some(false)`.
    {
        let adapter = write_mock_claude_adapter(
            dir.path(),
            "mock-claude-prompt-auth",
            "auth_error_on_prompt",
        );
        let settings_store = SettingsStore::new(dir.path().join("pa.settings.json"));
        let mut global = GlobalSettings::default();
        let cfg = global.providers.get_mut("claude-code").unwrap();
        cfg.binary_path = adapter.to_string_lossy().into_owned();
        cfg.claude_api_key_only = false;
        settings_store.save(&global).expect("save");

        let runtime = AcpRuntime::with_stores(
            settings_store,
            ThreadIndexStore::new(dir.path().join("pa.index.json")),
            Arc::new(InMemoryKeychain::new()),
        );
        let opened = runtime.open("us25-prompt-auth");
        assert!(opened.ok, "default-mode session/new should succeed: {opened:?}");
        let exec_id = opened.execution_id.unwrap();

        let prompted = runtime.prompt(&exec_id, "hello while signed out");
        assert!(!prompted.ok);
        assert_eq!(prompted.reason.as_deref(), Some("auth_required"));

        let readiness = runtime.harness_readiness_map(&global);
        assert_eq!(
            readiness.get("claude-code").copied().flatten(),
            Some(false),
            "readiness must report signed_in = Some(false) after session/prompt auth_required"
        );
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    // 2. `--hide-claude-auth` signed-out `session/new` message + `startupFailureReason`.
    for (name, mode, api_key_only) in [
        ("mock-claude-hide-out", "auth_error_hide_signed_out", true),
        ("mock-claude-org-pin", "auth_error_org_pin", false),
    ] {
        let adapter = write_mock_claude_adapter(dir.path(), name, mode);
        let settings_store = SettingsStore::new(dir.path().join(format!("{name}.settings.json")));
        let mut global = GlobalSettings::default();
        let cfg = global.providers.get_mut("claude-code").unwrap();
        cfg.binary_path = adapter.to_string_lossy().into_owned();
        cfg.claude_api_key_only = api_key_only;
        settings_store.save(&global).expect("save");

        let runtime = AcpRuntime::with_stores(
            settings_store,
            ThreadIndexStore::new(dir.path().join(format!("{name}.index.json"))),
            Arc::new(InMemoryKeychain::new()),
        );
        let opened = runtime.open("us25-auth-nuance");
        assert!(!opened.ok, "{name} must fail");
        assert_eq!(opened.reason.as_deref(), Some("auth_required"), "{name}");
        if api_key_only {
            let dump = read_env_dump(dir.path(), name);
            assert_eq!(dump["argv"], json!(["--hide-claude-auth"]));
        }
        assert!(runtime.shutdown(Duration::from_secs(2)));
    }
}

#[test]
fn settings_store_apply_update_enforces_claude_api_key_only_provenance_and_rejects_other_providers()
{
    let dir = tempfile::tempdir().expect("tempdir");
    let store = SettingsStore::new(dir.path().join("settings.json"));
    let empty_readiness = BTreeMap::new();

    // Default provenance is `Default`, value is `false`.
    let view0 = store
        .view(None, &empty_readiness, |_| None)
        .expect("default view");
    assert!(!view0.effective.providers["claude-code"].claude_api_key_only);
    assert_eq!(
        view0
            .effective
            .provenance
            .get("providers.claude-code.claudeApiKeyOnly"),
        Some(&SettingProvenance::Default)
    );

    // Global update flips `claudeApiKeyOnly` to `true` with `Global` provenance.
    let mut global_patch = BTreeMap::new();
    global_patch.insert(
        "claude-code".into(),
        ProviderSettingsPatch {
            claude_api_key_only: Some(true),
            ..Default::default()
        },
    );
    store
        .apply_update(SettingsUpdateInput {
            providers: global_patch,
            ..Default::default()
        })
        .expect("global claudeApiKeyOnly update");
    let view_global = store
        .view(None, &empty_readiness, |_| None)
        .expect("global view");
    assert!(view_global.effective.providers["claude-code"].claude_api_key_only);
    assert_eq!(
        view_global
            .effective
            .provenance
            .get("providers.claude-code.claudeApiKeyOnly"),
        Some(&SettingProvenance::Global)
    );

    // Project override flips `claudeApiKeyOnly` back to `false` with `Project` provenance.
    let mut proj_patch = BTreeMap::new();
    proj_patch.insert(
        "claude-code".into(),
        ProviderSettingsPatch {
            claude_api_key_only: Some(false),
            ..Default::default()
        },
    );
    store
        .apply_update(SettingsUpdateInput {
            project_id: Some("proj-claude".into()),
            providers: proj_patch,
            ..Default::default()
        })
        .expect("project claudeApiKeyOnly update");
    let view_proj = store
        .view(Some("proj-claude"), &empty_readiness, |_| None)
        .expect("project view");
    assert!(!view_proj.effective.providers["claude-code"].claude_api_key_only);
    assert_eq!(
        view_proj
            .effective
            .provenance
            .get("providers.claude-code.claudeApiKeyOnly"),
        Some(&SettingProvenance::Project)
    );

    // Both `Some(false)` and `Some(true)` MUST be rejected on non-`claude-code` providers
    // in BOTH global and project patches.
    for val in [false, true] {
        for project_id in [None, Some("proj-claude".to_string())] {
            let mut bad_providers = BTreeMap::new();
            bad_providers.insert(
                "cursor-agent".into(),
                ProviderSettingsPatch {
                    claude_api_key_only: Some(val),
                    ..Default::default()
                },
            );
            let err = store
                .apply_update(SettingsUpdateInput {
                    project_id,
                    providers: bad_providers,
                    ..Default::default()
                })
                .expect_err("non-claude provider must reject claudeApiKeyOnly");
            assert_eq!(
                err,
                SettingsError::InvalidPolicy("claude_api_key_only_only_valid_on_claude_code")
            );
        }
    }

    let final_view = store
        .view(Some("proj-claude"), &empty_readiness, |_| None)
        .expect("final view");
    assert!(
        !final_view
            .effective
            .provenance
            .contains_key("providers.cursor-agent.claudeApiKeyOnly"),
        "rejected patch must never pollute provenance"
    );
}
