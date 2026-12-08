// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! US-09 Golden-Path Rust E2E integration tests over `AcpRuntime` + command handlers.
//!
//! Exercises the complete multi-session Golden Path using mock-ACP stdio scripts
//! (`0` live `agy`, `0` live `grok`, `0` `login` calls):
//!
//! - Session 1 (`cursor-agent` mock): `bootstrap_session` -> `open` -> Turn 1 with
//!   `k5Attached === true` (`NOUS_GOLDEN_TURN_1`), 1 read tool + 1 workspace edit +
//!   1 pathless command approved via `respond_permission` + `record_git_sha_impl`.
//! - Close & Reap: `AcpRuntime::shutdown` -> 0 surviving mock child PIDs;
//!   `acp-thread-index.json` carries `cwdDigest`, `baseSha`, `headSha` and 0 raw
//!   workspace path bytes.
//! - Session 2 (cold restart): fresh `AcpRuntime` (`session_token == ""`) ->
//!   `bootstrap_session` binds token without `open` -> `list_resumable` ->
//!   `resume(exec1)` (replaying Turn 1 tools/messages with zero duplicate durable
//!   activity records) -> Turn 2 (`NOUS_GOLDEN_TURN_2`).
//! - Session 3 (cross-harness continuation -> `agy` mock): `continue_thread` from
//!   `exec1` to `agy`; asserts `claude-*` models are badged `"third-party via agy"`
//!   and never defaulted on the wire (`H6` / `OQ-2`); Turn 1 on `agy` receives
//!   `[Nous K5 Task Context v1]` + `[Nous Continuity Handoff v1]` (`<= 2 KiB`)
//!   referencing `exec1` (`baseSha`/`headSha` + touched relative files) with zero
//!   leaked prompts, assistant prose, diffs, or raw commands.
//!
//! Two entrypoints:
//! - `desktop_acp_e2e_golden_path_mock_authority`: runs in default `cargo test`
//!   against a loopback HTTP authority stand-in.
//! - `golden_path_live_server_e2e` (`#[ignore]`): invoked by
//!   `scripts/acceptance/golden-path-usability-smoke.ts` against the live Node
//!   backend (`architecture/src/server.ts`) and throwaway PostgreSQL 17 on
//!   `127.0.0.1:55433/nous_acceptance`.

#![cfg(unix)]

use nous_local_host::acp::commands::git_inspector::{git_snapshot_impl, record_git_sha_impl};
use nous_local_host::acp::context_bridge::{K5_BLOCK_FOOTER, K5_BLOCK_HEADER};
use nous_local_host::acp::provider_env::{is_third_party_agy_model_id, THIRD_PARTY_AGY_BADGE};
use nous_local_host::acp::thread_index::{compute_cwd_digest, ThreadIndexStore};
use nous_local_host::acp::{
    AcpRuntime, CONTINUITY_HANDOFF_FOOTER, CONTINUITY_HANDOFF_HEADER, MAX_CONTINUITY_HANDOFF_BYTES,
};
use nous_local_host::endpoint::LocalAdmissionAuthority;
use nous_local_host::keychain::InMemoryKeychain;
use nous_local_host::settings_store::{GlobalSettings, SettingsStore};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::fs;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const METRICS_PREFIX: &str = "NOUS_GOLDEN_E2E_METRICS ";
const TURN1_MARKER: &str = "NOUS_GOLDEN_TURN_1";
const TURN2_MARKER: &str = "NOUS_GOLDEN_TURN_2";
const AGY_TURN1_MARKER: &str = "NOUS_GOLDEN_AGY_TURN_1";
const THOUGHT_SENTINEL: &str = "NOUS_GOLDEN_THOUGHT_SENTINEL";
const DIFF_OLD_SENTINEL: &str = "NOUS_SECRET_DIFF_OLD_SENTINEL";
const DIFF_NEW_SENTINEL: &str = "NOUS_SECRET_DIFF_NEW_SENTINEL";
const PATHLESS_CMD_SENTINEL: &str = "NOUS_PATHLESS_CMD_SENTINEL";
const CURSOR_PROSE_1: &str = "NOUS_GOLDEN_ASSISTANT_PROSE_1";
const CURSOR_PROSE_2: &str = "NOUS_GOLDEN_ASSISTANT_PROSE_2";
const AGY_PROSE_1: &str = "NOUS_GOLDEN_AGY_ASSISTANT_PROSE_1";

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
        // SAFETY: guarded by `env_lock()` for the duration of this test.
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
            // SAFETY: same exclusive `env_lock()` as `set`.
            unsafe {
                match value {
                    Some(v) => std::env::set_var(key, v),
                    None => std::env::remove_var(key),
                }
            }
        }
    }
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
        if !name.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Ok(pid) = name.parse::<i32>() else {
            continue;
        };
        let Ok(bytes) = fs::read(entry.path().join("cmdline")) else {
            continue;
        };
        let cmd = String::from_utf8_lossy(&bytes).replace('\0', " ");
        if !cmd.trim().is_empty() {
            rows.push((pid, cmd));
        }
    }
    rows
}

fn pids_containing(marker: &str) -> BTreeSet<i32> {
    process_command_lines()
        .into_iter()
        .filter(|(_, cmd)| cmd.contains(marker))
        .map(|(pid, _)| pid)
        .collect()
}

fn run_git(cwd: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(cwd)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "-c",
            "user.name=Nous Golden Test",
            "-c",
            "user.email=golden-test@nous.local",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .output()
        .expect("spawn git");
    assert!(
        output.status.success(),
        "git {args:?} failed: stdout={} stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn init_temp_git_workspace(ws: &Path) -> String {
    fs::create_dir_all(ws.join("src")).expect("create src dir");
    fs::write(ws.join("src/sample.txt"), "golden sample read target\n").expect("write sample.txt");
    fs::write(ws.join("src/edit-me.txt"), "baseline line\n").expect("write edit-me.txt");
    run_git(ws, &["init", "-b", "main"]);
    run_git(ws, &["add", "."]);
    run_git(ws, &["commit", "-m", "initial golden baseline"]);
    let base_sha = run_git(ws, &["rev-parse", "HEAD"]);
    assert_eq!(base_sha.len(), 40, "expected 40-char git base sha");
    base_sha
}

fn cursor_fixture_session_new() -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../src/lib/__fixtures__/acp-wire/cursor-init-new.jsonl");
    let raw = fs::read_to_string(path).expect("read cursor fixture");
    let line = raw
        .lines()
        .find(|l| l.contains("\"availableModes\"") && l.contains("\"configOptions\""))
        .expect("cursor session/new line");
    let parsed: Value = serde_json::from_str(line).expect("parse cursor fixture json");
    let mut result = parsed.get("result").cloned().expect("cursor result");
    result["sessionId"] = json!("cursor-golden-sess-1");
    result
}

fn agy_fixture_session_new_claude_default() -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../src/lib/__fixtures__/acp-wire/agy-init-new.jsonl");
    let raw = fs::read_to_string(path).expect("read agy fixture");
    let line = raw
        .lines()
        .find(|l| l.contains("\"configOptions\"") && l.contains("\"thought_level\""))
        .expect("agy session/new line");
    let parsed: Value = serde_json::from_str(line).expect("parse agy fixture json");
    let mut result = parsed.get("result").cloned().expect("agy result");
    result["sessionId"] = json!("agy-golden-sess-1");
    // Deliberately advertise `claude-*` as the wire default so OQ-2 / H6 must
    // override it to a Gemini model via `session/set_config_option`.
    result["models"]["currentModelId"] = json!("claude-opus-5-5-high");
    result["configOptions"][0]["currentValue"] = json!("claude-opus-5-5");
    result
}

fn write_mock_cursor_script(dir: &Path, ws: &Path, session_new: &Value) -> PathBuf {
    let script_path = dir.join("mock-cursor-golden");
    let log_path = dir.join("mock-cursor-golden.rpc.jsonl");
    let env_path = dir.join("mock-cursor-golden.env.json");
    let sess_path = dir.join("mock-cursor-golden.session-new.json");
    fs::write(&sess_path, serde_json::to_string(session_new).unwrap()).expect("write cursor sess");

    let body = format!(
        r#"#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const {{ execFileSync }} = require('child_process');
const readline = require('readline');

const logPath = {log_lit:?};
const envPath = {env_lit:?};
const wsDir = {ws_lit:?};
const sessionNew = JSON.parse(fs.readFileSync({sess_lit:?}, 'utf8'));
const TURN1_MARKER = {t1:?};
const THOUGHT_SENTINEL = {thought:?};
const DIFF_OLD = {diff_old:?};
const DIFF_NEW = {diff_new:?};
const CMD_SENTINEL = {cmd_sentinel:?};
const PROSE_1 = {prose1:?};
const PROSE_2 = {prose2:?};

fs.writeFileSync(envPath, JSON.stringify({{
  argv: process.argv.slice(2),
  XAI_API_KEY: process.env.XAI_API_KEY ?? null,
  CURSOR_API_KEY: process.env.CURSOR_API_KEY ?? null,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY ?? null,
}}));

function send(obj) {{
  fs.writeSync(1, JSON.stringify(obj) + '\n');
}}

let pendingPromptId = null;
let pendingSessionId = null;

const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
rl.on('line', (line) => {{
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (typeof msg.method === 'string') {{
    fs.appendFileSync(logPath, JSON.stringify({{ method: msg.method, params: msg.params || {{}} }}) + '\n');
  }}

  // Handle response to our session/request_permission (id: 701).
  if (msg.id === 701 && msg.result !== undefined && pendingPromptId !== null) {{
    const outcome = msg.result && msg.result.outcome && msg.result.outcome.outcome;
    const optionId = msg.result && msg.result.outcome && msg.result.outcome.optionId;
    const sid = pendingSessionId || sessionNew.sessionId;
    const promptId = pendingPromptId;
    pendingPromptId = null;
    pendingSessionId = null;
    fs.appendFileSync(logPath, JSON.stringify({{ permissionReply: {{ outcome, optionId }} }}) + '\n');

    send({{
      jsonrpc: '2.0',
      method: 'session/update',
      params: {{
        sessionId: sid,
        update: {{
          sessionUpdate: 'tool_call',
          toolCallId: 't-cmd-golden-1',
          kind: 'command',
          title: 'Run workspace check',
          status: outcome === 'selected' ? 'completed' : 'declined'
        }}
      }}
    }});
    send({{
      jsonrpc: '2.0',
      method: 'session/update',
      params: {{
        sessionId: sid,
        update: {{
          sessionUpdate: 'agent_message_chunk',
          messageId: 'm-golden-turn1',
          content: {{ type: 'text', text: PROSE_1 + ' completed turn 1 cleanly.' }}
        }}
      }}
    }});
    send({{ jsonrpc: '2.0', id: promptId, result: {{ stopReason: 'end_turn' }} }});
    return;
  }}

  if (msg.method === 'initialize') {{
    send({{
      jsonrpc: '2.0',
      id: msg.id,
      result: {{
        protocolVersion: 1,
        agentCapabilities: {{ loadSession: true }},
        authMethods: [{{ id: 'cursor_login', name: 'Cursor Login' }}]
      }}
    }});
  }} else if (msg.method === 'authenticate') {{
    send({{ jsonrpc: '2.0', id: msg.id, result: {{}} }});
  }} else if (msg.method === 'session/new') {{
    send({{ jsonrpc: '2.0', id: msg.id, result: sessionNew }});
  }} else if (msg.method === 'session/set_config_option') {{
    send({{ jsonrpc: '2.0', id: msg.id, result: {{}} }});
  }} else if (msg.method === 'session/load') {{
    const sid = (msg.params && msg.params.sessionId) || sessionNew.sessionId;
    // Replay prior Turn 1 transcript + tools; AcpRuntime must rehydrate RAM
    // with zero duplicate durable events posted to PG.
    const replayUpdates = [
      {{
        sessionUpdate: 'user_message_chunk',
        content: {{ type: 'text', text: 'Implement golden task ' + TURN1_MARKER }}
      }},
      {{
        sessionUpdate: 'tool_call',
        toolCallId: 't-read-golden-1',
        kind: 'read',
        title: 'Read src/sample.txt',
        status: 'completed',
        locations: [{{ path: 'src/sample.txt' }}]
      }},
      {{
        sessionUpdate: 'tool_call',
        toolCallId: 't-edit-golden-1',
        kind: 'edit',
        title: 'Edit src/edit-me.txt',
        status: 'completed',
        locations: [{{ path: 'src/edit-me.txt' }}]
      }},
      {{
        sessionUpdate: 'tool_call',
        toolCallId: 't-cmd-golden-1',
        kind: 'command',
        title: 'Run workspace check',
        status: 'completed'
      }},
      {{
        sessionUpdate: 'agent_message_chunk',
        messageId: 'm-golden-turn1',
        content: {{ type: 'text', text: PROSE_1 + ' completed turn 1 cleanly.' }}
      }}
    ];
    for (const update of replayUpdates) {{
      send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update }} }});
    }}
    send({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: sid }} }});
  }} else if (msg.method === 'session/prompt') {{
    const sid = (msg.params && msg.params.sessionId) || sessionNew.sessionId;
    const blocks = (msg.params && msg.params.prompt) || [];
    const joined = blocks.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('\n');

    if (joined.includes(TURN1_MARKER)) {{
      // 1. Collapsed thought chunk (Channel 1 only; never in SQL).
      send({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{
          sessionId: sid,
          update: {{
            sessionUpdate: 'agent_thought_chunk',
            content: {{ type: 'text', text: THOUGHT_SENTINEL + ' inspecting workspace' }}
          }}
        }}
      }});
      // 2. Read tool inside workspace.
      send({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{
          sessionId: sid,
          update: {{
            sessionUpdate: 'tool_call',
            toolCallId: 't-read-golden-1',
            kind: 'read',
            title: 'Read src/sample.txt',
            status: 'completed',
            locations: [{{ path: 'src/sample.txt' }}]
          }}
        }}
      }});
      // 3. Real workspace edit + git commit so headSha advances past baseSha.
      const editFile = path.join(wsDir, 'src', 'edit-me.txt');
      fs.writeFileSync(editFile, 'baseline line\ngolden turn 1 edit\n');
      execFileSync('git', [
        '-c', 'user.name=Nous Golden Test',
        '-c', 'user.email=golden-test@nous.local',
        '-c', 'commit.gpgsign=false',
        'add', 'src/edit-me.txt'
      ], {{ cwd: wsDir, stdio: 'ignore' }});
      execFileSync('git', [
        '-c', 'user.name=Nous Golden Test',
        '-c', 'user.email=golden-test@nous.local',
        '-c', 'commit.gpgsign=false',
        'commit', '-m', 'golden turn 1 workspace edit'
      ], {{ cwd: wsDir, stdio: 'ignore' }});

      send({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{
          sessionId: sid,
          update: {{
            sessionUpdate: 'tool_call',
            toolCallId: 't-edit-golden-1',
            kind: 'edit',
            title: 'Edit src/edit-me.txt',
            status: 'completed',
            locations: [{{ path: 'src/edit-me.txt' }}],
            content: [{{
              type: 'diff',
              path: 'src/edit-me.txt',
              oldText: DIFF_OLD,
              newText: DIFF_NEW
            }}]
          }}
        }}
      }});
      // 4. Pathless command permission request -> awaits respond_permission.
      pendingPromptId = msg.id;
      pendingSessionId = sid;
      send({{
        jsonrpc: '2.0',
        id: 701,
        method: 'session/request_permission',
        params: {{
          sessionId: sid,
          toolCall: {{
            kind: 'command',
            title: 'Run workspace check',
            rawInput: {{ command: 'echo ' + CMD_SENTINEL }}
          }},
          options: [
            {{ optionId: 'allow_once', label: 'Approve', kind: 'allow_once' }},
            {{ optionId: 'reject_once', label: 'Decline', kind: 'reject_once' }}
          ]
        }}
      }});
    }} else {{
      // Turn 2 after cold-restart resume.
      send({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{
          sessionId: sid,
          update: {{
            sessionUpdate: 'agent_message_chunk',
            messageId: 'm-golden-turn2',
            content: {{ type: 'text', text: PROSE_2 + ' resumed turn 2 cleanly.' }}
          }}
        }}
      }});
      send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
    }}
  }} else if (msg.id !== undefined) {{
    send({{ jsonrpc: '2.0', id: msg.id, result: {{}} }});
  }}
}});
"#,
        log_lit = log_path.to_string_lossy(),
        env_lit = env_path.to_string_lossy(),
        ws_lit = ws.to_string_lossy(),
        sess_lit = sess_path.to_string_lossy(),
        t1 = TURN1_MARKER,
        thought = THOUGHT_SENTINEL,
        diff_old = DIFF_OLD_SENTINEL,
        diff_new = DIFF_NEW_SENTINEL,
        cmd_sentinel = PATHLESS_CMD_SENTINEL,
        prose1 = CURSOR_PROSE_1,
        prose2 = CURSOR_PROSE_2,
    );

    fs::write(&script_path, body).expect("write mock cursor script");
    let mut perms = fs::metadata(&script_path).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&script_path, perms).unwrap();
    script_path
}

fn write_mock_agy_script(dir: &Path, session_new: &Value) -> PathBuf {
    let script_path = dir.join("mock-agy-golden");
    let log_path = dir.join("mock-agy-golden.rpc.jsonl");
    let env_path = dir.join("mock-agy-golden.env.json");
    let sess_path = dir.join("mock-agy-golden.session-new.json");
    fs::write(&sess_path, serde_json::to_string(session_new).unwrap()).expect("write agy sess");

    let body = format!(
        r#"#!/usr/bin/env node
const fs = require('fs');
const readline = require('readline');

const logPath = {log_lit:?};
const envPath = {env_lit:?};
const sessionNew = JSON.parse(fs.readFileSync({sess_lit:?}, 'utf8'));
const AGY_PROSE = {agy_prose:?};

fs.writeFileSync(envPath, JSON.stringify({{
  argv: process.argv.slice(2),
  XAI_API_KEY: process.env.XAI_API_KEY ?? null,
  CURSOR_API_KEY: process.env.CURSOR_API_KEY ?? null,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY ?? null,
}}));

function send(obj) {{
  fs.writeSync(1, JSON.stringify(obj) + '\n');
}}

const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
rl.on('line', (line) => {{
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (typeof msg.method === 'string') {{
    fs.appendFileSync(logPath, JSON.stringify({{ method: msg.method, params: msg.params || {{}} }}) + '\n');
  }}
  if (msg.method === 'initialize') {{
    send({{
      jsonrpc: '2.0',
      id: msg.id,
      result: {{
        protocolVersion: 1,
        authMethods: [
          {{ id: 'oauth-personal' }},
          {{ id: 'oauth-business' }},
          {{ id: 'gemini-api-key' }}
        ]
      }}
    }});
  }} else if (msg.method === 'authenticate') {{
    send({{ jsonrpc: '2.0', id: msg.id, result: {{}} }});
  }} else if (msg.method === 'session/new') {{
    send({{ jsonrpc: '2.0', id: msg.id, result: sessionNew }});
  }} else if (msg.method === 'session/set_config_option') {{
    send({{ jsonrpc: '2.0', id: msg.id, result: {{}} }});
  }} else if (msg.method === 'session/prompt') {{
    const sid = (msg.params && msg.params.sessionId) || sessionNew.sessionId;
    send({{
      jsonrpc: '2.0',
      method: 'session/update',
      params: {{
        sessionId: sid,
        update: {{
          sessionUpdate: 'agent_message_chunk',
          messageId: 'm-agy-golden-1',
          content: {{ type: 'text', text: AGY_PROSE + ' continued cleanly in agy.' }}
        }}
      }}
    }});
    send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
  }} else if (msg.id !== undefined) {{
    send({{ jsonrpc: '2.0', id: msg.id, result: {{}} }});
  }}
}});
"#,
        log_lit = log_path.to_string_lossy(),
        env_lit = env_path.to_string_lossy(),
        sess_lit = sess_path.to_string_lossy(),
        agy_prose = AGY_PROSE_1,
    );

    fs::write(&script_path, body).expect("write mock agy script");
    let mut perms = fs::metadata(&script_path).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&script_path, perms).unwrap();
    script_path
}

fn read_rpc_log(path: &Path) -> Vec<Value> {
    let raw = fs::read_to_string(path).unwrap_or_default();
    raw.lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str::<Value>(l).expect("valid rpc log json"))
        .collect()
}

struct GoldenMetrics {
    exec1: String,
    exec2: String,
    base_sha: String,
    head_sha: String,
    session_token_1: String,
    session_token_2: String,
    cwd_digest: String,
    handoff_bytes: usize,
    k5_attached_session_1: bool,
    k5_attached_session_3: bool,
    recent_work_reflected_exec1: bool,
}

fn run_golden_path_sessions(scratch: &Path, is_live_server: bool) -> GoldenMetrics {
    let ws = scratch.join("workspace");
    let base_sha = init_temp_git_workspace(&ws);

    let mock_cursor = write_mock_cursor_script(scratch, &ws, &cursor_fixture_session_new());
    let mock_agy = write_mock_agy_script(scratch, &agy_fixture_session_new_claude_default());

    let settings_path = scratch.join("settings.json");
    let index_path = scratch.join("acp-thread-index.json");
    let settings_store = SettingsStore::new(settings_path.clone());
    let mut settings = GlobalSettings::default();
    settings
        .providers
        .get_mut("cursor-agent")
        .expect("cursor provider")
        .binary_path = mock_cursor.to_string_lossy().into_owned();
    settings
        .providers
        .get_mut("agy")
        .expect("agy provider")
        .binary_path = mock_agy.to_string_lossy().into_owned();
    settings_store.save(&settings).expect("save settings");

    let mut env = EnvGuard::new();
    env.set("NOUS_HARNESS_CWD", Some(&ws.to_string_lossy()));
    env.set("NOUS_HARNESS", Some("cursor-agent"));
    env.set("NOUS_CURSOR_MODEL", None);
    env.set("NOUS_AGY_AUTH_MODE", Some(""));
    env.set("GEMINI_API_KEY", Some(""));
    env.set("CURSOR_API_KEY", Some(""));
    env.set("XAI_API_KEY", Some(""));

    let cursor_marker = mock_cursor.to_string_lossy().into_owned();
    let agy_marker = mock_agy.to_string_lossy().into_owned();

    // ── Session 1: cursor-agent (MOCK-ACP) ──────────────────────────────────
    let rt1 = AcpRuntime::with_stores(
        SettingsStore::new(settings_path.clone()),
        ThreadIndexStore::new(index_path.clone()),
        Arc::new(InMemoryKeychain::new()),
    );
    assert_eq!(rt1.session_token(), "", "fresh runtime starts unbound");

    let (boot1_status, boot1_body) = rt1
        .bootstrap_session("")
        .expect("session 1 bootstrap_session");
    assert_eq!(boot1_status, 200, "session 1 bootstrap body={boot1_body}");
    let boot1_json: Value = serde_json::from_str(&boot1_body).expect("bootstrap1 json");
    let session_token_1 = boot1_json["sessionToken"]
        .as_str()
        .expect("sessionToken 1")
        .to_string();
    assert_eq!(rt1.session_token(), session_token_1);

    let opened = rt1.open(&session_token_1);
    assert!(opened.ok, "session 1 acp_open failed: {opened:?}");
    let exec1 = opened.execution_id.expect("exec1");

    // Capture initial baseSha before Turn 1 edits & commits.
    let initial_git = git_snapshot_impl(&rt1, &exec1).expect("initial git_snapshot_impl");
    assert_eq!(initial_git.base_sha.as_deref(), Some(base_sha.as_str()));

    // Dispatch Turn 1 on a worker thread so main thread can approve the pathless permission.
    let (tx, rx) = mpsc::channel();
    let rt1_worker = Arc::clone(&rt1);
    let exec1_for_prompt = exec1.clone();
    std::thread::spawn(move || {
        let reply = rt1_worker.prompt(
            &exec1_for_prompt,
            &format!("Implement golden task {TURN1_MARKER}"),
        );
        let _ = tx.send(reply);
    });

    // Wait for pending pathless command permission and approve via respond_permission.
    let perm_deadline = Instant::now() + Duration::from_secs(15);
    let mut approved_request_id: Option<String> = None;
    while Instant::now() < perm_deadline {
        let pending = rt1.pending_permissions(Some(&exec1));
        if let Some(item) = pending.first() {
            assert_eq!(item.tool_kind, "command", "expected pathless command request");
            let approved = rt1.respond_permission(&item.request_id, "allow_once", false);
            assert!(approved.ok, "respond_permission failed: {approved:?}");
            approved_request_id = Some(item.request_id.clone());
            break;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    assert!(
        approved_request_id.is_some(),
        "pathless permission request never arrived within 15s"
    );

    let turn1_reply = rx
        .recv_timeout(Duration::from_secs(20))
        .expect("Turn 1 prompt timed out");
    assert!(turn1_reply.ok, "Turn 1 prompt failed: {turn1_reply:?}");

    // Assert k5Attached === true on Session 1 Turn 1.
    let k5_status_1 = rt1.context_status(Some(&exec1));
    assert!(
        k5_status_1.k5_attached,
        "Session 1 first prompt must attach K5 task context: {k5_status_1:?}"
    );
    let cursor_rpc_1 = read_rpc_log(&scratch.join("mock-cursor-golden.rpc.jsonl"));
    let prompt1 = cursor_rpc_1
        .iter()
        .find(|r| r["method"] == "session/prompt")
        .expect("cursor Turn 1 session/prompt");
    let prompt1_blocks = prompt1["params"]["prompt"].as_array().expect("prompt1 blocks");
    assert!(
        prompt1_blocks
            .iter()
            .any(|b| b["text"].as_str().is_some_and(|t| t.starts_with(K5_BLOCK_HEADER) && t.ends_with(K5_BLOCK_FOOTER))),
        "Session 1 Turn 1 must deliver [Nous K5 Task Context v1]: {prompt1_blocks:?}"
    );

    // Record git SHA after Turn 1's real workspace edit + commit.
    let head_sha = run_git(&ws, &["rev-parse", "HEAD"]);
    assert_eq!(head_sha.len(), 40);
    assert_ne!(head_sha, base_sha, "Turn 1 workspace edit must advance HEAD");

    let recorded_sha = record_git_sha_impl(&rt1, &exec1);
    assert!(
        recorded_sha.ok,
        "acp_record_git_sha failed: {recorded_sha:?}"
    );
    let snap_after_t1 = rt1
        .threads()
        .into_iter()
        .find(|t| t.execution_id == exec1)
        .expect("exec1 thread snapshot");
    assert_eq!(snap_after_t1.base_sha.as_deref(), Some(base_sha.as_str()));
    assert_eq!(snap_after_t1.head_sha.as_deref(), Some(head_sha.as_str()));

    // In live server mode, confirm /api/lifecycle/recent-work automatically reflects exec1.
    let mut recent_work_reflected_exec1 = !is_live_server;
    if is_live_server {
        let rw_deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < rw_deadline {
            if let Ok((200, body)) = LocalAdmissionAuthority::default()
                .read("/api/lifecycle/recent-work?projectSlug=nous&limit=50", &session_token_1)
            {
                if let Ok(parsed) = serde_json::from_str::<Value>(&body) {
                    let has_exec1 = parsed["entries"]
                        .as_array()
                        .is_some_and(|rows| rows.iter().any(|r| r["executionId"] == exec1));
                    if parsed["state"] == "ready" && has_exec1 {
                        recent_work_reflected_exec1 = true;
                        break;
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        assert!(
            recent_work_reflected_exec1,
            "/api/lifecycle/recent-work did not reflect {exec1} automatically within 10s"
        );
    }

    // ── Close & Reap (Session 1 shutdown) ───────────────────────────────────
    assert!(
        rt1.shutdown(Duration::from_secs(5)),
        "Session 1 AcpRuntime::shutdown failed to reap mock cursor-agent"
    );
    std::thread::sleep(Duration::from_millis(200));
    assert!(
        pids_containing(&cursor_marker).is_empty(),
        "surviving mock cursor-agent child PIDs after Session 1 shutdown"
    );

    // Inspect acp-thread-index.json raw bytes: must have cwdDigest + SHAs and ZERO raw ws path.
    let expected_cwd_digest = compute_cwd_digest(&ws);
    let index_raw = fs::read_to_string(&index_path).expect("read acp-thread-index.json");
    assert!(
        index_raw.contains(&expected_cwd_digest),
        "acp-thread-index.json missing expected cwdDigest {expected_cwd_digest}: {index_raw}"
    );
    assert!(
        index_raw.contains(&base_sha) && index_raw.contains(&head_sha),
        "acp-thread-index.json must persist baseSha and headSha across restart: {index_raw}"
    );
    let ws_raw = ws.to_string_lossy();
    let ws_canon = fs::canonicalize(&ws)
        .unwrap_or_else(|_| ws.clone())
        .to_string_lossy()
        .into_owned();
    assert!(
        !index_raw.contains(ws_raw.as_ref()) && !index_raw.contains(&ws_canon),
        "acp-thread-index.json must NOT contain raw workspace path bytes"
    );

    // ── Session 2: Cold restart same-harness resume ─────────────────────────
    let rt2 = AcpRuntime::with_stores(
        SettingsStore::new(settings_path.clone()),
        ThreadIndexStore::new(index_path.clone()),
        Arc::new(InMemoryKeychain::new()),
    );
    assert_eq!(rt2.session_token(), "", "cold restart meta.session_token must be empty");
    assert!(rt2.threads().is_empty(), "cold restart RAM threads must be empty");

    let (boot2_status, boot2_body) = rt2
        .bootstrap_session(&session_token_1)
        .expect("session 2 bootstrap_session");
    assert_eq!(boot2_status, 200, "session 2 bootstrap body={boot2_body}");
    let boot2_json: Value = serde_json::from_str(&boot2_body).expect("bootstrap2 json");
    let session_token_2 = boot2_json["sessionToken"]
        .as_str()
        .expect("sessionToken 2")
        .to_string();
    assert_eq!(
        rt2.session_token(),
        session_token_2,
        "host_session_bootstrap must bind session_token without acp_open"
    );

    let resumable = rt2.list_resumable();
    let row = resumable
        .iter()
        .find(|r| r.execution_id == exec1)
        .expect("acp_list_resumable must return exec1");
    assert_eq!(row.harness, "cursor-agent");
    assert_eq!(row.cwd_digest, expected_cwd_digest);
    assert_eq!(row.base_sha.as_deref(), Some(base_sha.as_str()));
    assert_eq!(row.head_sha.as_deref(), Some(head_sha.as_str()));

    let resumed = rt2.resume(&exec1);
    assert!(resumed.ok, "Session 2 acp_resume({exec1}) failed: {resumed:?}");

    // Verify rehydrated thread carries SHAs + replayed opened/edited files in RAM.
    let resumed_snap = rt2
        .threads()
        .into_iter()
        .find(|t| t.execution_id == exec1)
        .expect("rehydrated exec1 snapshot");
    assert_eq!(resumed_snap.base_sha.as_deref(), Some(base_sha.as_str()));
    assert_eq!(resumed_snap.head_sha.as_deref(), Some(head_sha.as_str()));
    assert!(
        resumed_snap.opened_files.iter().any(|f| f.path == "src/sample.txt"),
        "rehydrated exec1 should include src/sample.txt"
    );
    assert!(
        resumed_snap.edited_files.iter().any(|f| f.path == "src/edit-me.txt"),
        "rehydrated exec1 should include src/edit-me.txt"
    );

    let turn2 = rt2.prompt(&exec1, &format!("Continue verified work {TURN2_MARKER}"));
    assert!(turn2.ok, "Session 2 Turn 2 prompt failed: {turn2:?}");

    // ── Session 3: Cross-harness continuation to agy (MOCK-ACP stdio) ───────
    let continued = rt2.continue_thread(&exec1, "agy", Some(&session_token_2));
    assert!(continued.ok, "Session 3 continue_thread failed: {continued:?}");
    let exec2 = continued.execution_id.expect("exec2");
    assert_ne!(exec2, exec1);
    assert_eq!(continued.prior_execution_id.as_deref(), Some(exec1.as_str()));
    assert_eq!(continued.harness.as_deref(), Some("agy"));

    // Verify mock-agy received `["acp"]` (never `login`).
    let agy_env: Value = serde_json::from_str(
        &fs::read_to_string(scratch.join("mock-agy-golden.env.json")).expect("read agy env"),
    )
    .expect("parse agy env");
    assert_eq!(agy_env["argv"], json!(["acp"]));

    // Verify H6 / OQ-2: claude-* badged "third-party via agy" and never defaulted.
    let agy_snap = rt2
        .threads()
        .into_iter()
        .find(|t| t.execution_id == exec2)
        .expect("exec2 agy snapshot");
    let model_opt = agy_snap
        .config_options
        .iter()
        .find(|o| o.id == "model")
        .expect("agy model configOption");
    let selected_agy_model = model_opt
        .current_value
        .as_deref()
        .expect("agy selected model");
    assert!(
        !is_third_party_agy_model_id(selected_agy_model),
        "agy must never default to a claude-* model, got {selected_agy_model}"
    );
    let claude_choices: Vec<_> = model_opt
        .options
        .iter()
        .filter(|c| is_third_party_agy_model_id(&c.id))
        .collect();
    assert!(
        !claude_choices.is_empty(),
        "agy fixture must include claude-* models to prove H6 badging"
    );
    for choice in claude_choices {
        assert_eq!(
            choice.description.as_deref(),
            Some(THIRD_PARTY_AGY_BADGE),
            "claude-* model {} must be badged {THIRD_PARTY_AGY_BADGE}",
            choice.id
        );
    }

    let agy_rpc_before_turn = read_rpc_log(&scratch.join("mock-agy-golden.rpc.jsonl"));
    let wire_override = agy_rpc_before_turn
        .iter()
        .find(|r| r["method"] == "session/set_config_option" && r["params"]["configId"] == "model")
        .expect("expected wire override away from claude-* default");
    assert!(
        !is_third_party_agy_model_id(wire_override["params"]["value"].as_str().unwrap_or("")),
        "wire override must pick a non-claude model"
    );

    // Send Turn 1 on agy.
    let agy_turn1 = rt2.prompt(
        &exec2,
        &format!("Complete cross-harness continuation {AGY_TURN1_MARKER}"),
    );
    assert!(agy_turn1.ok, "Session 3 agy Turn 1 failed: {agy_turn1:?}");
    let k5_status_3 = rt2.context_status(Some(&exec2));
    assert!(
        k5_status_3.k5_attached,
        "Session 3 agy Turn 1 must attach K5 task context: {k5_status_3:?}"
    );

    // Inspect agy wire prompt blocks: K5 + Continuity Handoff (<= 2 KiB) + user prompt.
    let agy_rpc_after = read_rpc_log(&scratch.join("mock-agy-golden.rpc.jsonl"));
    let agy_prompt = agy_rpc_after
        .iter()
        .find(|r| r["method"] == "session/prompt")
        .expect("agy session/prompt");
    let agy_blocks = agy_prompt["params"]["prompt"]
        .as_array()
        .expect("agy prompt blocks");
    assert_eq!(
        agy_blocks.len(),
        3,
        "agy Turn 1 must carry [K5, ContinuityHandoff, userPrompt]: {agy_blocks:?}"
    );
    let k5_text = agy_blocks[0]["text"].as_str().expect("k5 block text");
    let handoff_text = agy_blocks[1]["text"].as_str().expect("handoff block text");
    assert!(k5_text.starts_with(K5_BLOCK_HEADER) && k5_text.ends_with(K5_BLOCK_FOOTER));
    assert!(
        handoff_text.starts_with(CONTINUITY_HANDOFF_HEADER)
            && handoff_text.ends_with(CONTINUITY_HANDOFF_FOOTER)
    );
    assert!(
        handoff_text.len() <= MAX_CONTINUITY_HANDOFF_BYTES,
        "continuity handoff {} bytes exceeded 2 KiB",
        handoff_text.len()
    );
    assert!(handoff_text.contains(&format!("priorExecutionId={exec1}")));
    assert!(handoff_text.contains("fromHarness=cursor-agent"));
    assert!(handoff_text.contains("toHarness=agy"));
    assert!(handoff_text.contains(&format!("baseSha={base_sha}")));
    assert!(handoff_text.contains(&format!("headSha={head_sha}")));
    assert!(handoff_text.contains("src/edit-me.txt"));
    assert!(handoff_text.contains("src/sample.txt"));
    // US-27: prior user prompts and final assistant replies ARE carried in the bounded
    // local handoff capsule, while thoughts, raw tool diffs, and raw pathless commands never leak.
    assert!(handoff_text.contains(TURN1_MARKER));
    assert!(handoff_text.contains(TURN2_MARKER));
    assert!(handoff_text.contains(CURSOR_PROSE_1));
    assert!(handoff_text.contains(CURSOR_PROSE_2));
    for forbidden in [
        THOUGHT_SENTINEL,
        DIFF_OLD_SENTINEL,
        DIFF_NEW_SENTINEL,
        PATHLESS_CMD_SENTINEL,
    ] {
        assert!(
            !handoff_text.contains(forbidden),
            "continuity handoff leaked forbidden token {forbidden}: {handoff_text}"
        );
    }

    // Final shutdown & reap verification.
    assert!(
        rt2.shutdown(Duration::from_secs(5)),
        "Session 3 AcpRuntime::shutdown failed to reap mock agy"
    );
    std::thread::sleep(Duration::from_millis(200));
    assert!(
        pids_containing(&cursor_marker).is_empty(),
        "surviving mock cursor-agent PIDs after Session 3 shutdown"
    );
    assert!(
        pids_containing(&agy_marker).is_empty(),
        "surviving mock agy PIDs after Session 3 shutdown"
    );

    GoldenMetrics {
        exec1,
        exec2,
        base_sha,
        head_sha,
        session_token_1,
        session_token_2,
        cwd_digest: expected_cwd_digest,
        handoff_bytes: handoff_text.len(),
        k5_attached_session_1: k5_status_1.k5_attached,
        k5_attached_session_3: k5_status_3.k5_attached,
        recent_work_reflected_exec1,
    }
}

// ── Loopback mock authority for standalone `cargo test` ─────────────────────

#[derive(Clone, Debug)]
struct CapturedActivity {
    session_header: String,
    body: Value,
}

struct MockAuthority {
    stop: Arc<AtomicBool>,
    addr: SocketAddr,
    activities: Arc<Mutex<Vec<CapturedActivity>>>,
}

impl Drop for MockAuthority {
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
                            k.eq_ignore_ascii_case("content-length")
                                .then(|| v.trim().parse::<usize>().ok())
                                .flatten()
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

fn header_value(head: &str, name: &str) -> String {
    head.lines()
        .find_map(|line| {
            let (k, v) = line.split_once(':')?;
            k.eq_ignore_ascii_case(name).then(|| v.trim().to_string())
        })
        .unwrap_or_default()
}

fn mock_k5_start_context(execution_id: &str) -> Value {
    json!({
        "contractVersion": "nous_local_host/v1",
        "status": "admitted",
        "intent": {
            "schemaVersion": "2",
            "projectId": "nous",
            "sessionId": "golden.mock.sess",
            "executionId": execution_id,
            "taskId": "desktop.task.golden",
            "hostCapsuleDigest": "a".repeat(64),
            "taskContext": {
                "contractVersion": "context_mandatory_task_projection/v1",
                "watermark": "49",
                "compiled": {
                    "contractVersion": "context_task/v1",
                    "purpose": "task",
                    "projectId": "nous",
                    "taskId": "desktop.task.golden",
                    "capsuleId": "desktop.capsule.golden",
                    "capsuleGeneration": 1,
                    "capsuleDigest": "d".repeat(64),
                    "dependencyDigest": "b".repeat(64),
                    "records": [{
                        "projectId": "nous",
                        "recordId": "desktop.task.golden.p0",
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
}

fn spawn_mock_authority(home_root: &Path) -> MockAuthority {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind mock authority");
    let addr = listener.local_addr().expect("mock authority addr");
    let nous_dir = home_root.join("nous");
    fs::create_dir_all(&nous_dir).expect("create nous dir");
    fs::write(
        nous_dir.join("host-endpoint.json"),
        serde_json::to_vec(&json!({
            "bind": "127.0.0.1",
            "port": addr.port(),
            "token": "golden-mock-loopback-token",
        }))
        .unwrap(),
    )
    .expect("write mock host-endpoint.json");

    let stop = Arc::new(AtomicBool::new(false));
    let stop_bg = Arc::clone(&stop);
    let activities = Arc::new(Mutex::new(Vec::<CapturedActivity>::new()));
    let activities_bg = Arc::clone(&activities);
    let seq = Arc::new(AtomicUsize::new(1));

    std::thread::spawn(move || {
        for incoming in listener.incoming() {
            if stop_bg.load(Ordering::Relaxed) {
                break;
            }
            let Ok(mut stream) = incoming else { break };
            if stop_bg.load(Ordering::Relaxed) {
                break;
            }
            let req = read_http_request(&mut stream);
            let Some((head, body_raw)) = req.split_once("\r\n\r\n") else {
                continue;
            };
            let first_line = head.lines().next().unwrap_or("");
            let session_hdr = header_value(head, "x-nous-session");

            let (status, body) = if first_line.starts_with("POST /api/host-control/session/bootstrap ") {
                (
                    200,
                    json!({
                        "projectSlug": "nous",
                        "sessionToken": "golden.mock.sess.01",
                    })
                    .to_string(),
                )
            } else if first_line.starts_with("POST /api/host-control/session/start ") {
                let n = seq.fetch_add(1, Ordering::SeqCst);
                (
                    200,
                    json!({
                        "status": "started",
                        "executionId": format!("desktop.exec.golden.{n:02}"),
                        "taskId": format!("desktop.task.golden.{n:02}"),
                        "projectId": "nous",
                    })
                    .to_string(),
                )
            } else if first_line.starts_with("GET /api/host-control/start-context?executionId=") {
                let exec_id = first_line
                    .strip_prefix("GET /api/host-control/start-context?executionId=")
                    .and_then(|rest| rest.split_whitespace().next())
                    .unwrap_or("");
                (200, mock_k5_start_context(exec_id).to_string())
            } else if first_line.starts_with("POST /api/host-control/acp-activity ") {
                let parsed = serde_json::from_str::<Value>(body_raw.trim()).unwrap_or(Value::Null);
                activities_bg.lock().unwrap().push(CapturedActivity {
                    session_header: session_hdr,
                    body: parsed,
                });
                (200, r#"{"ok":true}"#.to_string())
            } else {
                (404, r#"{"status":"refused","reason":"not_admitted"}"#.to_string())
            };

            let resp = format!(
                "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        }
    });

    MockAuthority {
        stop,
        addr,
        activities,
    }
}

#[test]
fn desktop_acp_e2e_golden_path_mock_authority() {
    let _lock = env_lock();
    let dir = tempfile::tempdir().expect("tempdir");
    let home = dir.path().join("home");
    fs::create_dir_all(&home).unwrap();

    let mut env = EnvGuard::new();
    env.set("LOCALAPPDATA", Some(&home.to_string_lossy()));
    env.set("HOME", Some(&home.to_string_lossy()));

    let authority = spawn_mock_authority(&home);
    let metrics = run_golden_path_sessions(dir.path(), false);

    let posted = authority.activities.lock().unwrap().clone();
    let for_exec1: Vec<&Value> = posted
        .iter()
        .filter(|a| a.body["executionId"] == metrics.exec1)
        .map(|a| &a.body)
        .collect();
    let for_exec2: Vec<&Value> = posted
        .iter()
        .filter(|a| a.body["executionId"] == metrics.exec2)
        .map(|a| &a.body)
        .collect();

    assert!(posted
        .iter()
        .all(|a| a.session_header == "golden.mock.sess.01"));

    // Session 1 + Session 2 exact activity counts (zero replay duplication!).
    let count_kind = |rows: &[&Value], activity: &str| -> usize {
        rows.iter()
            .filter(|r| r["activity"] == activity)
            .count()
    };
    assert_eq!(count_kind(&for_exec1, "session_started"), 1);
    assert!(for_exec1
        .iter()
        .find(|r| r["activity"] == "session_started")
        .and_then(|r| r["activeSource"].as_str())
        .is_some());
    assert_eq!(count_kind(&for_exec1, "permission_decided"), 1);
    assert_eq!(
        count_kind(&for_exec1, "tool_completed"),
        4,
        "expected exactly 4 tool_completed (read + edit + command + git_sha; 0 replay dupes): {for_exec1:?}"
    );
    assert!(for_exec1.iter().any(|r| {
        r["activity"] == "tool_completed"
            && r["baseSha"] == metrics.base_sha
            && r["headSha"] == metrics.head_sha
    }));
    assert_eq!(
        count_kind(&for_exec1, "file_changed"),
        1,
        "expected exactly 1 file_changed (0 replay dupes)"
    );
    assert_eq!(count_kind(&for_exec1, "session_resumed"), 1);
    let exec1_turns: Vec<&&Value> = for_exec1
        .iter()
        .filter(|r| r["activity"] == "turn_completed")
        .collect();
    assert_eq!(exec1_turns.len(), 2, "expected 2 turn_completed for exec1");
    for turn in exec1_turns {
        assert_eq!(turn["outcome"], "succeeded");
        assert!(turn["byteCount"].as_u64().unwrap_or(0) > 0);
    }

    // Session 3 (agy) linked session_started + turn_completed.
    assert_eq!(count_kind(&for_exec2, "session_started"), 1);
    let agy_started = for_exec2
        .iter()
        .find(|r| r["activity"] == "session_started")
        .expect("agy session_started");
    assert_eq!(agy_started["harness"], "agy");
    assert_eq!(agy_started["fromHarness"], "cursor-agent");
    assert_eq!(agy_started["toHarness"], "agy");
    assert_eq!(agy_started["baseSha"], metrics.base_sha);
    assert_eq!(agy_started["headSha"], metrics.head_sha);
    assert_eq!(count_kind(&for_exec2, "turn_completed"), 1);

    // Zero raw prompts, assistant prose, thoughts, diffs, or raw commands in any activity.
    let serialized = serde_json::to_string(&for_exec1).unwrap()
        + &serde_json::to_string(&for_exec2).unwrap();
    for forbidden in [
        TURN1_MARKER,
        TURN2_MARKER,
        AGY_TURN1_MARKER,
        THOUGHT_SENTINEL,
        DIFF_OLD_SENTINEL,
        DIFF_NEW_SENTINEL,
        PATHLESS_CMD_SENTINEL,
        CURSOR_PROSE_1,
        CURSOR_PROSE_2,
        AGY_PROSE_1,
    ] {
        assert!(
            !serialized.contains(forbidden),
            "activity payload leaked forbidden sentinel {forbidden}"
        );
    }
}

#[test]
#[ignore]
fn golden_path_live_server_e2e() {
    let _lock = env_lock();
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    assert!(
        !local.is_empty() && Path::new(&local).join("nous/host-endpoint.json").is_file(),
        "LOCALAPPDATA/nous/host-endpoint.json must exist (started by golden-path-usability-smoke.ts)"
    );

    let dir = tempfile::tempdir().expect("tempdir");
    let metrics = run_golden_path_sessions(dir.path(), true);

    println!(
        "{METRICS_PREFIX}{}",
        json!({
            "exec1": metrics.exec1,
            "exec2": metrics.exec2,
            "baseSha": metrics.base_sha,
            "headSha": metrics.head_sha,
            "sessionToken1": metrics.session_token_1,
            "sessionToken2": metrics.session_token_2,
            "cwdDigest": metrics.cwd_digest,
            "handoffBytes": metrics.handoff_bytes,
            "k5AttachedSession1": metrics.k5_attached_session_1,
            "k5AttachedSession3": metrics.k5_attached_session_3,
            "recentWorkReflectedExec1": metrics.recent_work_reflected_exec1,
        })
    );
}
