// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Integration and unit tests for US-23:
//! - G1: `agy` quota/upstream errors reported as `end_turn` (`rate_limit` + `resetAt` / `provider_error`, auto-fallback)
//! - G3: RPC error taxonomy (`{code, clipped redacted message}`, `-32000` & `-32603 No browser` -> `auth_required`, else `harness_error`, 90 s startup timeouts)
//! - G7: `session/resume` preferred over `session/load` when advertised, with `session/load` fallback and mode preservation
//! - G5: Client-side follow-up queue while a turn runs (DTO visibility, FIFO drain, clear on Stop, capacity bound)

use super::*;
use crate::acp::integrations::antigravity::turn_outcome::{classify_agy_turn_outcome, AgyTurnEvidence};
use crate::acp::protocol::{sanitize_visible_error_text, MAX_VISIBLE_ERROR_CHARS};
use crate::acp::resume::merge_resumed_config_options;
#[cfg(unix)]
use fixtures::spawn_wp12_admission_server;

#[test]
fn startup_timeouts_are_90s_and_claude_load_stays_180s() {
    assert_eq!(ACP_STARTUP_REQUEST_TIMEOUT, Duration::from_secs(90));
    let dir = tempfile::tempdir().expect("tempdir");
    let runtime = AcpRuntime::with_stores(
        SettingsStore::new(dir.path().join("settings.json")),
        ThreadIndexStore::new(dir.path().join("index.json")),
        Arc::new(InMemoryKeychain::new()),
    );
    for kind in ["agy", "cursor-agent", "grok-build", "claude-code"] {
        assert_eq!(
            runtime.session_new_timeout_for(kind),
            Duration::from_secs(90),
            "{kind} session/new timeout"
        );
    }
    for kind in ["agy", "cursor-agent", "grok-build"] {
        assert_eq!(
            runtime.session_load_timeout_for(kind),
            Duration::from_secs(90),
            "{kind} session/load timeout"
        );
    }
    assert_eq!(
        runtime.session_load_timeout_for("claude-code"),
        Duration::from_secs(180)
    );
}

#[test]
fn init_advertises_session_resume_handles_agy_and_cursor_wire_fixtures() {
    let integrations = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/integrations");
    let agy_raw = std::fs::read_to_string(
        integrations.join("antigravity/__fixtures__/agy-init-new.jsonl"),
    )
    .expect("agy fixture");
    let agy_init: Value = agy_raw
        .lines()
        .map(|l| serde_json::from_str::<Value>(l).expect("json"))
        .find(|v| v.get("id") == Some(&json!(1)) && v.get("result").is_some())
        .and_then(|v| v.get("result").cloned())
        .expect("agy initialize result");
    assert!(
        init_advertises_session_resume(&agy_init),
        "agy 1.5.25 fixture advertises sessionCapabilities.resume"
    );

    let cursor_raw = std::fs::read_to_string(
        integrations.join("cursor/__fixtures__/cursor-init-new.jsonl"),
    )
    .expect("cursor fixture");
    let cursor_init: Value = cursor_raw
        .lines()
        .map(|l| serde_json::from_str::<Value>(l).expect("json"))
        .find(|v| v.get("id") == Some(&json!(1)) && v.get("result").is_some())
        .and_then(|v| v.get("result").cloned())
        .expect("cursor initialize result");
    assert!(
        !init_advertises_session_resume(&cursor_init),
        "cursor fixture does not advertise sessionCapabilities.resume"
    );

    assert!(!init_advertises_session_resume(&json!({
        "agentCapabilities": { "sessionCapabilities": { "resume": null } }
    })));
    assert!(!init_advertises_session_resume(&json!({
        "agentCapabilities": { "sessionCapabilities": { "resume": false } }
    })));
    assert!(init_advertises_session_resume(&json!({
        "agent_capabilities": { "session_capabilities": { "resume": {} } }
    })));
}

#[test]
fn merge_resumed_config_options_preserves_prior_mode_when_omitted() {
    let existing = vec![
        ConfigOptionDto {
            id: "model".into(),
            label: "Model".into(),
            category: "model".into(),
            kind: "select".into(),
            current_value: Some("gemini-4-neon".into()),
            options: Vec::new(),
        },
        ConfigOptionDto {
            id: "mode".into(),
            label: "Mode".into(),
            category: "mode".into(),
            kind: "select".into(),
            current_value: Some("auto".into()),
            options: Vec::new(),
        },
    ];
    let incoming_without_mode = vec![ConfigOptionDto {
        id: "model".into(),
        label: "Model".into(),
        category: "model".into(),
        kind: "select".into(),
        current_value: Some("gemini-4-carbon".into()),
        options: Vec::new(),
    }];
    let merged = merge_resumed_config_options(&existing, incoming_without_mode);
    assert_eq!(merged.len(), 2);
    assert_eq!(
        merged
            .iter()
            .find(|o| o.id == "mode")
            .and_then(|o| o.current_value.as_deref()),
        Some("auto")
    );
    assert_eq!(
        merged
            .iter()
            .find(|o| o.id == "model")
            .and_then(|o| o.current_value.as_deref()),
        Some("gemini-4-carbon")
    );
    assert_eq!(merge_resumed_config_options(&existing, Vec::new()), existing);
}

#[cfg(unix)]
fn write_us23_mock_script(dir: &Path, name: &str, mode: &str) -> (PathBuf, PathBuf) {
    use std::os::unix::fs::PermissionsExt;

    let script_path = dir.join(name);
    let log_path = dir.join(format!("{name}.methods.log"));
    let body = format!(
        r#"#!/usr/bin/env node
const fs = require('fs');
const readline = require('readline');
const mode = {mode:?};
const logPath = {log_lit:?};
function send(obj) {{
  fs.writeSync(1, JSON.stringify(obj) + '\n');
}}
const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
let sessionCount = 0;
let promptCount = 0;
let activePromptId = null;

rl.on('line', (line) => {{
  if (!line.trim()) return;
  let msg;
  try {{ msg = JSON.parse(line); }} catch {{ return; }}
  const method = msg.method;
  if (typeof method === 'string') {{
    fs.appendFileSync(logPath, method + ':' + JSON.stringify(msg.params || {{}}) + '\n');
  }}
  if (method === 'initialize') {{
    const caps = (mode === 'resume_ok' || mode === 'resume_fallback_load')
      ? {{ loadSession: true, sessionCapabilities: {{ resume: {{}}, load: {{}} }} }}
      : {{ loadSession: true, sessionCapabilities: {{ list: {{}} }} }};
    send({{
      jsonrpc: '2.0',
      id: msg.id,
      result: {{
        protocolVersion: 1,
        agentCapabilities: caps,
        authMethods: [{{ id: 'oauth-personal' }}, {{ id: 'cursor_login' }}]
      }}
    }});
  }} else if (method === 'authenticate') {{
    if (mode === 'auth_no_browser') {{
      send({{ jsonrpc: '2.0', id: msg.id, error: {{ code: -32603, message: 'No browser is available here to complete sign-in.' }} }});
    }} else if (mode === 'auth_internal_error') {{
      send({{ jsonrpc: '2.0', id: msg.id, error: {{ code: -32603, message: 'Internal error: invalid MCP schema Bearer topsecret1234567890' }} }});
    }} else if (mode === 'auth_code_32000') {{
      send({{ jsonrpc: '2.0', id: msg.id, error: {{ code: -32000, message: 'Credentials missing' }} }});
    }} else {{
      send({{ jsonrpc: '2.0', id: msg.id, result: {{}} }});
    }}
  }} else if (method === 'session/new') {{
    if (mode === 'session_new_error') {{
      send({{ jsonrpc: '2.0', id: msg.id, error: {{ code: -32602, message: 'Invalid params: workspace config broken' }} }});
      return;
    }}
    sessionCount += 1;
    const sid = mode + '-sess-' + sessionCount;
    const opts = mode === 'cursor_options'
      ? [
          {{
            id: 'model', name: 'Model', category: 'model', type: 'select',
            currentValue: 'gemini-4-neon',
            options: [
              {{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }},
              {{ value: 'gpt-5-pro', name: 'GPT-5 Pro' }}
            ]
          }},
          {{
            id: 'thought_level', name: 'Thinking', category: 'thought_level', type: 'select',
            currentValue: 'medium',
            options: [
              {{ value: 'medium', name: 'Medium' }},
              {{ value: 'high', name: 'High' }}
            ]
          }}
        ]
      : [
          {{
            id: 'model', name: 'Model', category: 'model', type: 'select',
            currentValue: 'gemini-4-neon',
            options: [{{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }}]
          }},
          {{
            id: 'mode', name: 'Mode', category: 'mode', type: 'select',
            currentValue: 'auto',
            options: [{{ value: 'default', name: 'Default' }}, {{ value: 'auto', name: 'Auto' }}]
          }}
        ];
    send({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: sid, configOptions: opts }} }});
  }} else if (method === 'session/resume') {{
    const sid = (msg.params && msg.params.sessionId) || 'resumed';
    if (mode === 'resume_fallback_load') {{
      send({{ jsonrpc: '2.0', id: msg.id, error: {{ code: -32601, message: 'session/resume unsupported' }} }});
    }} else {{
      // Intentionally omit `mode` from configOptions to prove T3 #50263 mode preservation.
      send({{
        jsonrpc: '2.0',
        id: msg.id,
        result: {{
          sessionId: sid,
          configOptions: [{{
            id: 'model', name: 'Model', category: 'model', type: 'select',
            currentValue: 'gemini-4-neon',
            options: [{{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }}]
          }}]
        }}
      }});
    }}
  }} else if (method === 'session/load') {{
    const sid = (msg.params && msg.params.sessionId) || 'loaded';
    if (mode === 'replay_on_load') {{
      send({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{
          sessionId: sid,
          update: {{
            sessionUpdate: 'user_message_chunk',
            messageId: 'm-hist-user-1',
            content: {{ type: 'text', text: 'prior-user-turn' }}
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
            messageId: 'm-hist-agent-1',
            content: {{ type: 'text', text: 'prior-agent-reply' }}
          }}
        }}
      }});
    }}
    if (mode === 'cursor_options') {{
      send({{
        jsonrpc: '2.0',
        id: msg.id,
        result: {{
          sessionId: sid,
          configOptions: [
            {{
              id: 'model', name: 'Model', category: 'model', type: 'select',
              currentValue: 'gemini-4-neon',
              options: [
                {{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }},
                {{ value: 'gpt-5-pro', name: 'GPT-5 Pro' }}
              ]
            }},
            {{
              id: 'thought_level', name: 'Thinking', category: 'thought_level', type: 'select',
              currentValue: 'medium',
              options: [
                {{ value: 'medium', name: 'Medium' }},
                {{ value: 'high', name: 'High' }}
              ]
            }}
          ]
        }}
      }});
      return;
    }}
    send({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: sid }} }});
  }} else if (method === 'session/cancel') {{
    if (activePromptId !== null) {{
      const pid = activePromptId;
      activePromptId = null;
      send({{ jsonrpc: '2.0', id: pid, result: {{ stopReason: 'cancelled' }} }});
    }}
  }} else if (method === 'session/prompt') {{
    promptCount += 1;
    const sid = (msg.params && msg.params.sessionId) || 'sess';
    activePromptId = msg.id;
    if (mode === 'agy_quota_end_turn') {{
      activePromptId = null;
      send({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{
          sessionId: sid,
          update: {{
            sessionUpdate: 'tool_call',
            toolCallId: 'call-quota-1',
            kind: 'read',
            title: 'Read README.md',
            status: 'in_progress'
          }}
        }}
      }});
      send({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{
          sessionId: sid,
          update: {{
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call-quota-1',
            status: 'failed',
            rawOutput: {{
              error: 'Agent execution terminated due to error. ("agent executor error: Error 429, Message: Quota exhausted for test model., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:googleapis.com metadata:map[quotaResetDelay:3600s quotaResetTimeStamp:2026-11-09T01:05:00Z] reason:QUOTA_EXHAUSTED]]")'
            }}
          }}
        }}
      }});
      send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
    }} else if (mode === 'agy_quoted_notice') {{
      activePromptId = null;
      send({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{
          sessionId: sid,
          update: {{
            sessionUpdate: 'agent_message_chunk',
            messageId: 'm-quote',
            content: {{
              type: 'text',
              text: 'Usage Limit Reached\n\nYou have reached your current quota for this period. Example log: Error 429, Message: Quota exhausted., Status: RESOURCE_EXHAUSTED, reason:QUOTA_EXHAUSTED'
            }}
          }}
        }}
      }});
      send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
    }} else if (mode === 'agy_502_prefix') {{
      activePromptId = null;
      send({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{
          sessionId: sid,
          update: {{
            sessionUpdate: 'agent_message_chunk',
            messageId: 'm-502',
            content: {{
              type: 'text',
              text: 'Agent execution terminated due to error. Error 502, Message: Bad Gateway: Failed to connect to backend API, Status: 502 Bad Gateway, Details: []'
            }}
          }}
        }}
      }});
      send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
    }} else if (mode === 'slow_then_fast_queue') {{
      const delay = promptCount === 1 ? 180 : 15;
      const pid = msg.id;
      const idx = promptCount;
      setTimeout(() => {{
        if (activePromptId !== pid) return;
        activePromptId = null;
        send({{
          jsonrpc: '2.0',
          method: 'session/update',
          params: {{
            sessionId: sid,
            update: {{
              sessionUpdate: 'agent_message_chunk',
              messageId: 'm-q-' + idx,
              content: {{ type: 'text', text: 'reply-' + idx }}
            }}
          }}
        }});
        send({{ jsonrpc: '2.0', id: pid, result: {{ stopReason: 'end_turn' }} }});
      }}, delay);
    }} else if (mode === 'agy_empty_end_turn') {{
      activePromptId = null;
      send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
    }} else if (mode === 'hold_until_cancel') {{
      send({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{
          sessionId: sid,
          update: {{
            sessionUpdate: 'tool_call',
            toolCallId: 't-hold',
            kind: 'execute',
            title: 'Long command',
            status: 'running'
          }}
        }}
      }});
    }} else {{
      activePromptId = null;
      send({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{
          sessionId: sid,
          update: {{
            sessionUpdate: 'agent_message_chunk',
            messageId: 'm-ok-' + process.pid + '-' + promptCount,
            content: {{ type: 'text', text: 'ok-' + mode }}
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
        mode = mode,
        log_lit = log_path.to_string_lossy(),
    );
    std::fs::write(&script_path, body).expect("write mock script");
    let mut perms = std::fs::metadata(&script_path).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&script_path, perms).unwrap();
    (script_path, log_path)
}

#[cfg(unix)]
fn build_us23_runtime(
    dir: &Path,
    harness: &str,
    agy_bin: Option<&Path>,
    cursor_bin: Option<&Path>,
    auto_fallback: bool,
) -> (Arc<AcpRuntime>, thread_index::test_support::StubAdmissionServer) {
    let ws = dir.join("workspace");
    std::fs::create_dir_all(&ws).unwrap();
    let settings_store = SettingsStore::new(dir.join("settings.json"));
    let mut global = GlobalSettings::default();
    global.fallback.auto_fallback_enabled = auto_fallback;
    if let Some(bin) = agy_bin {
        let cfg = global
            .providers
            .entry("agy".into())
            .or_insert_with(|| ProviderSettings::default_for("agy"));
        cfg.enabled = true;
        cfg.binary_path = bin.to_string_lossy().into_owned();
    }
    if let Some(bin) = cursor_bin {
        let cfg = global
            .providers
            .entry("cursor-agent".into())
            .or_insert_with(|| ProviderSettings::default_for("cursor-agent"));
        cfg.enabled = true;
        cfg.binary_path = bin.to_string_lossy().into_owned();
    }
    settings_store.save(&global).expect("save settings");

    let runtime = AcpRuntime::with_stores(
        settings_store,
        ThreadIndexStore::new(dir.join("index.json")),
        Arc::new(InMemoryKeychain::new()),
    );
    let server = spawn_wp12_admission_server(dir);
    *runtime.shared.admission_endpoint_for_test.lock().unwrap() =
        Some(server.endpoint_file.clone());
    {
        let mut overrides = runtime.shared.signed_in_overrides_for_test.lock().unwrap();
        overrides.insert("agy".into(), Some(true));
        overrides.insert("cursor-agent".into(), Some(true));
    }
    {
        let mut rt = runtime.shared.lock_runtime().unwrap();
        rt.meta.cwd = ws;
        rt.meta.harness = harness.into();
        rt.meta.model.clear();
    }
    (runtime, server)
}

#[cfg(unix)]
#[test]
fn g1_agy_quota_error_in_failed_tool_produces_rate_limit_reset_at_and_triggers_auto_fallback() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (agy_quota, _) = write_us23_mock_script(dir.path(), "mock-agy-quota", "agy_quota_end_turn");
    let (cursor_ok, _) = write_us23_mock_script(dir.path(), "mock-cursor-ok", "cursor_ok");

    // Part A: With auto-fallback disabled, agy 429 reported as end_turn fails with rate_limit + resetAt.
    let (rt_no_fb, _srv_a) = build_us23_runtime(dir.path(), "agy", Some(&agy_quota), None, false);
    let opened = rt_no_fb.open("sess-g1-a");
    assert!(opened.ok, "open failed: {opened:?}");
    let exec_id = opened.execution_id.expect("exec_id");

    let reply = rt_no_fb.prompt(&exec_id, "Inspect README");
    assert!(!reply.ok, "429 end_turn must not succeed: {reply:?}");
    assert_eq!(reply.reason.as_deref(), Some("rate_limit"));
    assert_eq!(reply.reset_at.as_deref(), Some("2026-11-09T01:05:00Z"));
    assert!(
        reply
            .error_message
            .as_deref()
            .unwrap_or("")
            .contains("Antigravity quota"),
        "expected quota copy: {reply:?}"
    );

    let emitted = rt_no_fb.shared.emitted_for_test.lock().unwrap().clone();
    let err_event = emitted
        .iter()
        .find(|e| e.get("kind").and_then(Value::as_str) == Some("error"))
        .expect("must emit kind:error banner event");
    assert_eq!(err_event["reason"], "rate_limit");
    assert_eq!(err_event["resetAt"], "2026-11-09T01:05:00Z");
    assert_eq!(err_event["providerCode"], "RESOURCE_EXHAUSTED");

    let recorded = rt_no_fb.shared.recorded_for_test.lock().unwrap().clone();
    let turn_rec = recorded
        .iter()
        .rev()
        .find(|r| r.get("activity").and_then(Value::as_str) == Some("turn_completed"))
        .expect("turn_completed record");
    assert_eq!(turn_rec["reasonCode"], "rate_limit");
    assert!(turn_rec.get("message").is_none(), "no raw error text in nous_events");
    assert!(rt_no_fb.shutdown(Duration::from_secs(2)));

    // Part B: With auto-fallback enabled and Cursor signed in, rate_limit triggers fallback replay.
    let dir_fb = tempfile::tempdir().expect("tempdir fb");
    let (rt_fb, _srv_fb) = build_us23_runtime(
        dir_fb.path(),
        "agy",
        Some(&agy_quota),
        Some(&cursor_ok),
        true,
    );
    rt_fb.set_fallback_replay_timeout(Duration::from_secs(5));
    let opened_fb = rt_fb.open("sess-g1-b");
    assert!(opened_fb.ok, "open fb failed: {opened_fb:?}");
    let exec_fb = opened_fb.execution_id.expect("exec_fb");

    let rt_confirm = Arc::clone(&rt_fb);
    let handle = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let req_id = rt_confirm
                .shared
                .emitted_for_test
                .lock()
                .unwrap()
                .iter()
                .find(|e| e.get("kind").and_then(Value::as_str) == Some("fallback_replay_pending"))
                .and_then(|e| {
                    assert_eq!(e["reasonCode"], "rate_limit");
                    assert_eq!(e["fromHarness"], "agy");
                    assert_eq!(e["toHarness"], "cursor-agent");
                    e.get("requestId").and_then(Value::as_str).map(str::to_string)
                });
            if let Some(id) = req_id {
                let ack = rt_confirm.respond_fallback_replay(&id, true);
                assert!(ack.ok, "confirm replay: {ack:?}");
                return;
            }
            assert!(Instant::now() < deadline, "timed out waiting for fallback_replay_pending");
            std::thread::sleep(Duration::from_millis(15));
        }
    });

    let fb_reply = rt_fb.prompt(&exec_fb, "Inspect README");
    handle.join().expect("confirm thread");
    assert!(fb_reply.ok, "fallback replay to Cursor must succeed: {fb_reply:?}");
    assert_eq!(fb_reply.harness.as_deref(), Some("cursor-agent"));
    assert_eq!(fb_reply.status.as_deref(), Some("waiting"));
    assert!(rt_fb.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn g1_agy_quoted_notice_succeeds_and_termination_prefix_produces_provider_error() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (agy_quote, _) = write_us23_mock_script(dir.path(), "mock-agy-quote", "agy_quoted_notice");
    let (rt_quote, _srv_q) = build_us23_runtime(dir.path(), "agy", Some(&agy_quote), None, false);
    let opened = rt_quote.open("sess-quote");
    assert!(opened.ok);
    let exec_id = opened.execution_id.unwrap();
    let reply = rt_quote.prompt(&exec_id, "Quote the error");
    assert!(reply.ok, "ordinary reply quoting quota notice must succeed: {reply:?}");
    assert_eq!(reply.status.as_deref(), Some("waiting"));
    assert!(
        !rt_quote
            .shared
            .emitted_for_test
            .lock()
            .unwrap()
            .iter()
            .any(|e| e.get("kind").and_then(Value::as_str) == Some("error")),
        "must not emit error event for ordinary quoted text"
    );
    assert!(rt_quote.shutdown(Duration::from_secs(2)));

    let dir2 = tempfile::tempdir().expect("tempdir 502");
    let (agy_502, _) = write_us23_mock_script(dir2.path(), "mock-agy-502", "agy_502_prefix");
    let (rt_502, _srv_502) = build_us23_runtime(dir2.path(), "agy", Some(&agy_502), None, false);
    let opened2 = rt_502.open("sess-502");
    assert!(opened2.ok);
    let exec_id2 = opened2.execution_id.unwrap();
    let reply2 = rt_502.prompt(&exec_id2, "Do work");
    assert!(!reply2.ok);
    assert_eq!(reply2.reason.as_deref(), Some("provider_error"));
    assert!(
        reply2
            .error_message
            .as_deref()
            .unwrap_or("")
            .contains("Bad Gateway"),
        "expected Bad Gateway copy: {reply2:?}"
    );
    assert!(rt_502.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn g3_rpc_error_taxonomy_distinguishes_auth_required_from_harness_error_with_redacted_text() {
    let dir = tempfile::tempdir().expect("tempdir");

    // 1. -32603 "No browser is available here" on authenticate -> auth_required
    let (bin_nb, _) = write_us23_mock_script(dir.path(), "mock-nb", "auth_no_browser");
    let (rt_nb, _srv_nb) = build_us23_runtime(dir.path(), "agy", Some(&bin_nb), None, false);
    let r_nb = rt_nb.open("sess-nb");
    assert!(!r_nb.ok);
    assert_eq!(r_nb.reason.as_deref(), Some("auth_required"));
    assert_eq!(r_nb.error_code, Some(-32603));
    assert!(rt_nb.shutdown(Duration::from_secs(2)));

    // 2. -32000 on authenticate (without English auth words) -> auth_required
    let dir2 = tempfile::tempdir().expect("tempdir 2");
    let (bin_32000, _) = write_us23_mock_script(dir2.path(), "mock-32000", "auth_code_32000");
    let (rt_32000, _srv_32000) = build_us23_runtime(dir2.path(), "agy", Some(&bin_32000), None, false);
    let r_32000 = rt_32000.open("sess-32000");
    assert!(!r_32000.ok);
    assert_eq!(r_32000.reason.as_deref(), Some("auth_required"));
    assert_eq!(r_32000.error_code, Some(-32000));
    assert!(rt_32000.shutdown(Duration::from_secs(2)));

    // 3. -32603 internal error on authenticate -> harness_error (NOT auth_required!) with redacted visible text
    let dir3 = tempfile::tempdir().expect("tempdir 3");
    let (bin_int, _) = write_us23_mock_script(dir3.path(), "mock-int", "auth_internal_error");
    let (rt_int, _srv_int) = build_us23_runtime(dir3.path(), "agy", Some(&bin_int), None, false);
    let r_int = rt_int.open("sess-int");
    assert!(!r_int.ok);
    assert_eq!(
        r_int.reason.as_deref(),
        Some("harness_error"),
        "non-auth -32603 on authenticate must not be blamed on auth_required: {r_int:?}"
    );
    assert_eq!(r_int.error_code, Some(-32603));
    let msg = r_int.error_message.as_deref().unwrap_or("");
    assert!(msg.contains("Internal error: invalid MCP schema"), "msg={msg}");
    assert!(msg.contains("[REDACTED_SECRET]"), "msg={msg}");
    assert!(!msg.contains("topsecret1234567890"), "secret must be redacted");
    assert!(rt_int.shutdown(Duration::from_secs(2)));

    // 4. -32602 on session/new -> harness_error with visible text
    let dir4 = tempfile::tempdir().expect("tempdir 4");
    let (bin_sn, _) = write_us23_mock_script(dir4.path(), "mock-sn", "session_new_error");
    let (rt_sn, _srv_sn) = build_us23_runtime(dir4.path(), "agy", Some(&bin_sn), None, false);
    let r_sn = rt_sn.open("sess-sn");
    assert!(!r_sn.ok);
    assert_eq!(r_sn.reason.as_deref(), Some("harness_error"));
    assert_eq!(r_sn.error_code, Some(-32602));
    assert_eq!(
        r_sn.error_message.as_deref(),
        Some("Invalid params: workspace config broken")
    );
    assert!(rt_sn.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn g7_resume_prefers_session_resume_over_session_load_and_falls_back_cleanly() {
    // Subcase A: Agent advertises sessionCapabilities.resume -> uses session/resume (never session/load),
    // preserves in-RAM messages and prior mode option when omitted.
    let dir_a = tempfile::tempdir().expect("tempdir a");
    let (bin_a, log_a) = write_us23_mock_script(dir_a.path(), "mock-resume-ok", "resume_ok");
    let (rt_a, _srv_a) = build_us23_runtime(dir_a.path(), "agy", Some(&bin_a), None, false);
    let opened_a = rt_a.open("sess-g7-a");
    assert!(opened_a.ok, "{opened_a:?}");
    let exec_a = opened_a.execution_id.unwrap();
    let p_a = rt_a.prompt(&exec_a, "Hello before resume");
    assert!(p_a.ok, "{p_a:?}");

    let resumed_a = rt_a.resume(&exec_a);
    assert!(resumed_a.ok, "session/resume must succeed: {resumed_a:?}");
    let log_text_a = std::fs::read_to_string(&log_a).expect("read log a");
    assert!(
        log_text_a.contains("session/resume:"),
        "expected session/resume call:\n{log_text_a}"
    );
    assert!(
        !log_text_a.contains("session/load:"),
        "must not call session/load when session/resume succeeded:\n{log_text_a}"
    );
    let snap_a = rt_a.threads().into_iter().next().expect("thread a");
    assert!(
        snap_a.messages.iter().any(|m| m.text == "Hello before resume"),
        "session/resume must preserve existing in-RAM transcript"
    );
    assert_eq!(
        snap_a
            .config_options
            .iter()
            .find(|o| o.id == "mode")
            .and_then(|o| o.current_value.as_deref()),
        Some("auto"),
        "omitted mode in session/resume must preserve prior mode state"
    );
    assert!(rt_a.shutdown(Duration::from_secs(2)));

    // Subcase B: Agent advertises resume, but session/resume fails (-32601) -> falls back to session/load.
    let dir_b = tempfile::tempdir().expect("tempdir b");
    let (bin_b, log_b) =
        write_us23_mock_script(dir_b.path(), "mock-resume-fb", "resume_fallback_load");
    let (rt_b, _srv_b) = build_us23_runtime(dir_b.path(), "agy", Some(&bin_b), None, false);
    let opened_b = rt_b.open("sess-g7-b");
    assert!(opened_b.ok);
    let exec_b = opened_b.execution_id.unwrap();
    let resumed_b = rt_b.resume(&exec_b);
    assert!(resumed_b.ok, "load fallback must succeed: {resumed_b:?}");
    let log_text_b = std::fs::read_to_string(&log_b).expect("read log b");
    assert!(log_text_b.contains("session/resume:"), "{log_text_b}");
    assert!(log_text_b.contains("session/load:"), "{log_text_b}");
    assert!(rt_b.shutdown(Duration::from_secs(2)));

    // Subcase C: Agent does NOT advertise sessionCapabilities.resume -> calls session/load directly.
    let dir_c = tempfile::tempdir().expect("tempdir c");
    let (bin_c, log_c) = write_us23_mock_script(dir_c.path(), "mock-load-only", "load_only");
    let (rt_c, _srv_c) = build_us23_runtime(dir_c.path(), "cursor-agent", None, Some(&bin_c), false);
    let opened_c = rt_c.open("sess-g7-c");
    assert!(opened_c.ok);
    let exec_c = opened_c.execution_id.unwrap();
    let resumed_c = rt_c.resume(&exec_c);
    assert!(resumed_c.ok, "{resumed_c:?}");
    let log_text_c = std::fs::read_to_string(&log_c).expect("read log c");
    assert!(!log_text_c.contains("session/resume:"), "{log_text_c}");
    assert!(log_text_c.contains("session/load:"), "{log_text_c}");
    assert!(rt_c.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn g5_followup_sent_while_turn_runs_queues_exposes_dto_and_runs_in_fifo_order() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (bin, log_path) = write_us23_mock_script(dir.path(), "mock-queue", "slow_then_fast_queue");
    let (runtime, _srv) = build_us23_runtime(dir.path(), "agy", Some(&bin), None, false);
    let opened = runtime.open("sess-g5");
    assert!(opened.ok, "{opened:?}");
    let exec_id = opened.execution_id.unwrap();

    let rt_turn1 = Arc::clone(&runtime);
    let exec_turn1 = exec_id.clone();
    let turn1_handle = std::thread::spawn(move || rt_turn1.prompt(&exec_turn1, "first-turn"));

    // Wait until turn 1 is actively running.
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        let running = runtime
            .shared
            .lock_runtime()
            .unwrap()
            .turn_states
            .get(&exec_id)
            .is_some_and(|ts| ts.active.is_some());
        if running {
            break;
        }
        assert!(Instant::now() < deadline, "turn 1 did not start in time");
        std::thread::sleep(Duration::from_millis(5));
    }

    // Enqueue two follow-up prompts while turn 1 runs -> accepted as queued (NOT "busy").
    let q1 = runtime.prompt(&exec_id, "second-queued");
    assert!(q1.ok, "follow-up 1 must be queued, not busy: {q1:?}");
    assert_eq!(q1.status.as_deref(), Some("queued"));
    assert_eq!(q1.queued, Some(true));
    assert_eq!(q1.queued_count, Some(1));

    let q2 = runtime.prompt(&exec_id, "third-queued");
    assert!(q2.ok, "follow-up 2 must be queued: {q2:?}");
    assert_eq!(q2.status.as_deref(), Some("queued"));
    assert_eq!(q2.queued, Some(true));
    assert_eq!(q2.queued_count, Some(2));

    // Verify DTO snapshot exposes queued count & bounded previews while running.
    let snap_mid = runtime
        .threads()
        .into_iter()
        .find(|t| t.execution_id == exec_id)
        .expect("thread snapshot");
    assert_eq!(snap_mid.queued_prompts, 2);
    assert_eq!(snap_mid.queued_messages, vec!["second-queued", "third-queued"]);

    // Wait for turn 1 + drained queued turns to complete.
    let final_reply = turn1_handle.join().expect("turn 1 thread");
    assert!(final_reply.ok, "drained turns must finish cleanly: {final_reply:?}");
    assert_eq!(final_reply.status.as_deref(), Some("waiting"));

    let snap_end = runtime
        .threads()
        .into_iter()
        .find(|t| t.execution_id == exec_id)
        .expect("end snapshot");
    assert_eq!(snap_end.queued_prompts, 0);
    assert!(snap_end.queued_messages.is_empty());

    // Confirm all three prompts arrived at the mock harness strictly in FIFO order.
    let log_text = std::fs::read_to_string(&log_path).expect("read log");
    let prompt_lines: Vec<&str> = log_text
        .lines()
        .filter(|line| line.starts_with("session/prompt:"))
        .collect();
    assert_eq!(prompt_lines.len(), 3, "expected 3 prompt RPCs:\n{log_text}");
    assert!(prompt_lines[0].contains("first-turn"), "{prompt_lines:?}");
    assert!(prompt_lines[1].contains("second-queued"), "{prompt_lines:?}");
    assert!(prompt_lines[2].contains("third-queued"), "{prompt_lines:?}");

    let emitted = runtime.shared.emitted_for_test.lock().unwrap().clone();
    assert!(emitted.iter().any(|e| {
        e.get("kind").and_then(Value::as_str) == Some("queue")
            && e.get("queuedPrompts").and_then(Value::as_u64) == Some(2)
    }));
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn g5_stop_clears_queued_followups_and_queue_full_enforces_bound() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (bin, log_path) = write_us23_mock_script(dir.path(), "mock-hold", "hold_until_cancel");
    let (runtime, _srv) = build_us23_runtime(dir.path(), "agy", Some(&bin), None, false);
    let opened = runtime.open("sess-g5-stop");
    assert!(opened.ok);
    let exec_id = opened.execution_id.unwrap();

    let rt_t1 = Arc::clone(&runtime);
    let exec_t1 = exec_id.clone();
    let t1 = std::thread::spawn(move || rt_t1.prompt(&exec_t1, "first-held"));

    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        let written = runtime
            .shared
            .lock_runtime()
            .unwrap()
            .turn_states
            .get(&exec_id)
            .and_then(|ts| ts.active.as_ref())
            .is_some_and(|a| a.prompt_written);
        if written {
            break;
        }
        assert!(Instant::now() < deadline, "prompt was not written");
        std::thread::sleep(Duration::from_millis(5));
    }

    for i in 1..=MAX_QUEUED_FOLLOWUPS {
        let q = runtime.prompt(&exec_id, &format!("queued-{i}"));
        assert!(q.ok, "queued-{i} should succeed: {q:?}");
        assert_eq!(q.queued_count, Some(i));
    }
    let overflow = runtime.prompt(&exec_id, "overflow-9");
    assert!(!overflow.ok);
    assert_eq!(overflow.reason.as_deref(), Some("queue_full"));

    // User Stop cancels turn 1 AND clears all queued follow-ups without sending them.
    let stopped = runtime.interrupt(&exec_id);
    assert!(stopped.ok, "interrupt failed: {stopped:?}");
    let t1_reply = t1.join().expect("t1 join");
    assert_eq!(t1_reply.status.as_deref(), Some("interrupted"));

    let snap = runtime
        .threads()
        .into_iter()
        .find(|t| t.execution_id == exec_id)
        .expect("snap");
    assert_eq!(snap.queued_prompts, 0);
    assert!(snap.queued_messages.is_empty());

    let log_text = std::fs::read_to_string(&log_path).expect("log");
    let prompt_count = log_text
        .lines()
        .filter(|line| line.starts_with("session/prompt:"))
        .count();
    assert_eq!(
        prompt_count, 1,
        "queued follow-ups must NOT be dispatched after user Stop:\n{log_text}"
    );
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn dogfood4_recovery_replay_renders_before_new_user_prompt_without_duplicates() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (bin, log_path) = write_us23_mock_script(dir.path(), "mock-replay-load", "replay_on_load");
    let (runtime, _srv) = build_us23_runtime(dir.path(), "cursor-agent", None, Some(&bin), false);

    let opened = runtime.open("sess-dogfood4");
    assert!(opened.ok, "{opened:?}");
    let exec_id = opened.execution_id.unwrap();

    // Subcase A: Thread has an empty in-RAM message buffer and needs recovery
    // (simulating cold/rehydrated recovery where `session/load` replays prior
    // history). Recovery must run BEFORE pushing/emitting the new user prompt so
    // replayed history renders above (not beneath) the newest user message.
    runtime.kill_unresponsive_child_and_mark_recovery();
    runtime.shared.emitted_for_test.lock().unwrap().clear();

    let reply1 = runtime.prompt(&exec_id, "newest-user-prompt");
    assert!(reply1.ok, "recovery prompt must succeed: {reply1:?}");

    let snap1 = runtime
        .threads()
        .into_iter()
        .find(|t| t.execution_id == exec_id)
        .expect("thread snapshot after turn 1");
    let pairs1: Vec<(&str, &str)> = snap1
        .messages
        .iter()
        .map(|m| (m.role.as_str(), m.text.as_str()))
        .collect();
    assert_eq!(
        pairs1,
        vec![
            ("user", "prior-user-turn"),
            ("agent", "prior-agent-reply"),
            ("user", "newest-user-prompt"),
            ("agent", "ok-replay_on_load"),
        ],
        "replayed history must precede the newest user prompt without duplication"
    );

    let emitted1: Vec<(String, String)> = runtime
        .shared
        .emitted_for_test
        .lock()
        .unwrap()
        .iter()
        .filter(|e| e.get("kind").and_then(Value::as_str) == Some("message"))
        .map(|e| {
            (
                e.get("role").and_then(Value::as_str).unwrap_or("").to_string(),
                e.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
            )
        })
        .collect();
    assert_eq!(
        emitted1,
        vec![
            ("user".into(), "prior-user-turn".into()),
            ("agent".into(), "prior-agent-reply".into()),
            ("user".into(), "newest-user-prompt".into()),
            ("agent".into(), "ok-replay_on_load".into()),
        ],
        "emitted message stream must deliver replayed history before the new user prompt"
    );

    // Subcase B: Thread ALREADY holds transcript messages in RAM and requires
    // another recovery (`session/load` replays the same history again). Recovery
    // must NOT duplicate the existing transcript or re-emit duplicate replay lines.
    runtime.kill_unresponsive_child_and_mark_recovery();
    runtime.shared.emitted_for_test.lock().unwrap().clear();

    let reply2 = runtime.prompt(&exec_id, "second-follow-up");
    assert!(reply2.ok, "second recovery prompt must succeed: {reply2:?}");

    let snap2 = runtime
        .threads()
        .into_iter()
        .find(|t| t.execution_id == exec_id)
        .expect("thread snapshot after turn 2");
    let pairs2: Vec<(&str, &str)> = snap2
        .messages
        .iter()
        .map(|m| (m.role.as_str(), m.text.as_str()))
        .collect();
    assert_eq!(
        pairs2,
        vec![
            ("user", "prior-user-turn"),
            ("agent", "prior-agent-reply"),
            ("user", "newest-user-prompt"),
            ("agent", "ok-replay_on_load"),
            ("user", "second-follow-up"),
            ("agent", "ok-replay_on_load"),
        ],
        "subsequent recovery must not duplicate already-loaded transcript messages"
    );

    let emitted2: Vec<(String, String)> = runtime
        .shared
        .emitted_for_test
        .lock()
        .unwrap()
        .iter()
        .filter(|e| e.get("kind").and_then(Value::as_str) == Some("message"))
        .map(|e| {
            (
                e.get("role").and_then(Value::as_str).unwrap_or("").to_string(),
                e.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
            )
        })
        .collect();
    assert_eq!(
        emitted2,
        vec![
            ("user".into(), "second-follow-up".into()),
            ("agent".into(), "ok-replay_on_load".into()),
        ],
        "warm recovery with existing in-RAM transcript must not re-emit duplicate replay messages"
    );

    let log_text = std::fs::read_to_string(&log_path).expect("read log");
    assert_eq!(
        log_text
            .lines()
            .filter(|line| line.starts_with("session/load:"))
            .count(),
        2,
        "both recoveries must have run session/load:\n{log_text}"
    );
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

fn agy_evidence_from_failed_tool(text: &str) -> AgyTurnEvidence {
    let mut ev = AgyTurnEvidence::default();
    ev.record_tool_update(
        &json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "call-err-1",
            "status": "failed",
            "rawOutput": { "error": text }
        }),
        "failed",
    );
    ev
}

#[test]
fn agy_classifier_quota_refusal_and_non_ascii_reset_timestamp() {
    assert_eq!(
        classify_agy_turn_outcome("cancelled", &AgyTurnEvidence::default()),
        None
    );

    let refusal =
        classify_agy_turn_outcome("refusal", &AgyTurnEvidence::default()).expect("refusal");
    assert_eq!(refusal.reason, "rate_limit");
    assert_eq!(refusal.code.as_deref(), Some("QUOTA_EXHAUSTED"));
    assert_eq!(refusal.reset_at, None);
    assert!(!refusal.thread_broken);

    let quota_go = "Agent execution terminated due to error. Error 429, Message: Quota exhausted., Status: RESOURCE_EXHAUSTED, Details: [map[metadata:map[quotaResetTimeStamp:2026-11-09T01:05:00Z] reason:QUOTA_EXHAUSTED]]";
    let res = classify_agy_turn_outcome("end_turn", &agy_evidence_from_failed_tool(quota_go))
        .expect("quota error");
    assert_eq!(res.reason, "rate_limit");
    assert_eq!(res.code.as_deref(), Some("RESOURCE_EXHAUSTED"));
    assert_eq!(res.reset_at.as_deref(), Some("2026-11-09T01:05:00Z"));

    let quota_json = r#"RESOURCE_EXHAUSTED (code 429): {"error":{"code":429,"details":[{"reason":"QUOTA_EXHAUSTED","metadata":{"quotaResetTimeStamp":"2026-11-09T01:05:00.250+07:00"}}],"status":"RESOURCE_EXHAUSTED"}}"#;
    let res_json =
        classify_agy_turn_outcome("end_turn", &agy_evidence_from_failed_tool(quota_json))
            .expect("json quota");
    assert_eq!(res_json.reason, "rate_limit");
    assert_eq!(
        res_json.reset_at.as_deref(),
        Some("2026-11-09T01:05:00.250+07:00")
    );

    // I-1: multi-byte UTF-8 and non-digit signs inside quotaResetTimeStamp must never panic.
    for malformed in [
        "Error 429, Status: RESOURCE_EXHAUSTED, quotaResetTimeStamp:2026-11-09T01:05:0\u{00E9}Z",
        "Error 429, Status: RESOURCE_EXHAUSTED, quotaResetTimeStamp:2026-11-09T01:05:0\u{FFFD}Z",
        "Error 429, Status: RESOURCE_EXHAUSTED, quotaResetTimeStamp:2026-+1-+1T+0:+5:+0Z",
    ] {
        let out = classify_agy_turn_outcome("end_turn", &agy_evidence_from_failed_tool(malformed))
            .expect("malformed timestamp still classifies rate_limit without panic");
        assert_eq!(out.reason, "rate_limit");
        assert_eq!(out.reset_at, None, "must reject non-ASCII/malformed ts: {malformed}");
    }
}

#[test]
fn agy_classifier_thinking_signature_provider_errors_empty_turn_and_non_reply_gate() {
    for sig in [
        r#"Error 400, Message: {"error":{"message":"messages.1.content.0.thinking.signature: Field required"}}, Status: INVALID_ARGUMENT"#,
        r#"Error 400, Message: {"error":{"message":"messages.3.content.0: Invalid `signature` in `thinking` block"}}, Status: INVALID_ARGUMENT"#,
        "Agent execution terminated due to error. INVALID_THINKING_SIGNATURE",
    ] {
        let out = classify_agy_turn_outcome("end_turn", &agy_evidence_from_failed_tool(sig))
            .expect("thinking signature error");
        assert_eq!(out.reason, "provider_error");
        assert_eq!(out.code.as_deref(), Some("INVALID_THINKING_SIGNATURE"));
        assert!(out.thread_broken);
    }

    let bad_gw = "Agent execution terminated due to error. Error 502, Message: Bad Gateway: Failed to connect to backend API, Status: 502 Bad Gateway, Details: []";
    let gw = classify_agy_turn_outcome("end_turn", &agy_evidence_from_failed_tool(bad_gw))
        .expect("502 error");
    assert_eq!(gw.reason, "provider_error");
    assert_eq!(gw.message, "Bad Gateway: Failed to connect to backend API");
    assert!(!gw.thread_broken);

    // M-4: leading whitespace chunk before termination prefix still coalesces and classifies.
    let mut chunked = AgyTurnEvidence::default();
    chunked.record_agent_chunk("\n  ", Some("m-err"));
    chunked.record_agent_chunk("Agent execution ", Some("m-err"));
    chunked.record_agent_chunk(
        "terminated due to error. Error 429, Status: RESOURCE_EXHAUSTED, quotaResetTimeStamp:2026-11-09T01:05:00Z",
        Some("m-err"),
    );
    let chunked_res =
        classify_agy_turn_outcome("end_turn", &chunked).expect("chunked prefix classifies");
    assert_eq!(chunked_res.reason, "rate_limit");
    assert_eq!(chunked_res.reset_at.as_deref(), Some("2026-11-09T01:05:00Z"));

    // 0-byte end_turn -> provider_error (EMPTY_TURN); once activity recorded -> None.
    let empty = classify_agy_turn_outcome("end_turn", &AgyTurnEvidence::default())
        .expect("0-byte end_turn must fail");
    assert_eq!(empty.reason, "provider_error");
    assert_eq!(empty.code.as_deref(), Some("EMPTY_TURN"));
    let mut active = AgyTurnEvidence::default();
    active.mark_activity();
    assert_eq!(classify_agy_turn_outcome("end_turn", &active), None);

    // Ordinary reply text and normal failed tools must never trigger false positives.
    let mut quoted = AgyTurnEvidence::default();
    quoted.record_agent_chunk(
        "When agy fails it prints: Agent execution terminated due to error. Error 429, Status: RESOURCE_EXHAUSTED",
        Some("m-q"),
    );
    assert_eq!(classify_agy_turn_outcome("end_turn", &quoted), None);
    let normal_fail = agy_evidence_from_failed_tool("test result: FAILED. 1 passed; 1 failed");
    assert_eq!(classify_agy_turn_outcome("end_turn", &normal_fail), None);
}

#[test]
fn sanitize_visible_error_text_clips_and_redacts_secrets() {
    let fake_jwt = ["eyJhbGciOiJIUzI1NiJ9", "payload", "sig"].join(".");
    let fake_aiza = ["AIzaSy", "DummyKeyValue1234567890"].concat();
    let fake_sk = ["sk", "live", "dummytest1234567890"].join("-");
    let raw = format!(
        "Upstream failed with Bearer {fake_jwt} and api_key={fake_aiza} and {fake_sk}"
    );
    let sanitized = sanitize_visible_error_text(&raw).expect("sanitized");
    assert!(!sanitized.contains(&fake_jwt));
    assert!(!sanitized.contains(&fake_aiza));
    assert!(!sanitized.contains(&fake_sk));
    assert!(sanitized.contains("[REDACTED_SECRET]"));

    let long = "x".repeat(500);
    let clipped = sanitize_visible_error_text(&long).expect("clipped");
    assert_eq!(clipped.chars().count(), MAX_VISIBLE_ERROR_CHARS);
}

#[test]
fn m3_warm_recovery_allows_session_meta_while_suppressing_replay_updates() {
    let dir = tempfile::tempdir().expect("tempdir");
    let runtime = AcpRuntime::with_stores(
        SettingsStore::new(dir.path().join("settings.json")),
        ThreadIndexStore::new(dir.path().join("index.json")),
        Arc::new(InMemoryKeychain::new()),
    );
    let mut rt = runtime.shared.lock_runtime().unwrap();
    let ts = rt
        .turn_states
        .entry("exec.m3".into())
        .or_default();
    ts.suppress_recovery_updates = true;
    ts.accepting_updates = false;

    for meta_kind in [
        "config_option_update",
        "current_mode_update",
        "session_info_update",
    ] {
        assert!(
            allow_and_touch_session_update(&mut rt, "exec.m3", false, meta_kind, &json!({})),
            "{meta_kind} must pass during warm recovery"
        );
    }
    for replay_kind in ["agent_message_chunk", "user_message_chunk", "tool_call"] {
        assert!(
            !allow_and_touch_session_update(&mut rt, "exec.m3", false, replay_kind, &json!({})),
            "{replay_kind} must stay suppressed during warm recovery"
        );
    }
}

#[cfg(unix)]
#[test]
fn g1_agy_zero_byte_end_turn_fails_with_empty_turn_provider_error() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (agy_empty, _) = write_us23_mock_script(dir.path(), "mock-agy-empty", "agy_empty_end_turn");
    let (runtime, _srv) = build_us23_runtime(dir.path(), "agy", Some(&agy_empty), None, false);

    let opened = runtime.open("sess-empty");
    assert!(opened.ok, "open failed: {opened:?}");
    let exec_id = opened.execution_id.expect("exec_id");

    let reply = runtime.prompt(&exec_id, "Hello");
    assert!(!reply.ok, "0-byte agy end_turn must fail: {reply:?}");
    assert_eq!(reply.reason.as_deref(), Some("provider_error"));

    let emitted = runtime.shared.emitted_for_test.lock().unwrap().clone();
    let err_event = emitted
        .iter()
        .find(|e| e.get("kind").and_then(Value::as_str) == Some("error"))
        .expect("must emit kind:error for EMPTY_TURN");
    assert_eq!(err_event["providerCode"], "EMPTY_TURN");
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn harness_switch_recovers_cursor_thread_and_reapplies_us18_options() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (cursor_bin, cursor_log) =
        write_us23_mock_script(dir.path(), "mock-cursor-opts", "cursor_options");
    let (agy_bin, _) = write_us23_mock_script(dir.path(), "mock-agy-switch", "agy_ok");
    let (runtime, _srv) = build_us23_runtime(
        dir.path(),
        "cursor-agent",
        Some(&agy_bin),
        Some(&cursor_bin),
        false,
    );

    let opened = runtime.open("sess-switch");
    assert!(opened.ok, "open cursor thread failed: {opened:?}");
    let exec_id = opened.execution_id.expect("exec_id");

    let set_model = runtime.set_option(&exec_id, "model", "gpt-5-pro");
    assert!(set_model.ok, "set model failed: {set_model:?}");
    let set_thought = runtime.set_option(&exec_id, "thought_level", "high");
    assert!(set_thought.ok, "set thought_level failed: {set_thought:?}");

    let r1 = runtime.prompt(&exec_id, "First prompt on cursor");
    assert!(r1.ok, "turn 1 failed: {r1:?}");

    // Switch active harness to agy; this stops the cursor child and marks live threads for recovery.
    let sel = runtime.select("agy");
    assert!(sel.ok, "select agy failed: {sel:?}");

    // Prompting the prior cursor-agent thread must recover onto cursor-agent and reapply persisted options.
    let r2 = runtime.prompt(&exec_id, "Second prompt after harness switch");
    assert!(r2.ok, "turn 2 after harness switch failed: {r2:?}");
    assert_eq!(r2.harness.as_deref(), Some("cursor-agent"));

    let snap = runtime
        .threads()
        .into_iter()
        .find(|t| t.execution_id == exec_id)
        .expect("cursor thread snapshot");
    let user_turns: Vec<u32> = snap
        .messages
        .iter()
        .filter(|m| m.role == "user")
        .map(|m| m.turn_index)
        .collect();
    assert_eq!(user_turns, vec![1, 2]);

    let log_text = std::fs::read_to_string(&cursor_log).expect("read cursor log");
    let load_pos = log_text
        .find("session/load:")
        .expect("cursor recovery must invoke session/load");
    let after_load = &log_text[load_pos..];
    assert!(
        after_load.contains(r#""configId":"model","value":"gpt-5-pro""#)
            || after_load.contains(r#""value":"gpt-5-pro""#),
        "persisted model must be reapplied after recovery:\n{after_load}"
    );
    assert!(
        after_load.contains(r#""configId":"thought_level","value":"high""#)
            || after_load.contains(r#""value":"high""#),
        "persisted thought_level must be reapplied after recovery:\n{after_load}"
    );
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn observed_agy_auth_retained_across_harness_switch() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (agy_ok, _) = write_us23_mock_script(dir.path(), "mock-agy-auth-ok", "agy_ok");
    let (cursor_ok, _) = write_us23_mock_script(dir.path(), "mock-cursor-auth-ok", "cursor_ok");
    let (runtime, _srv) = build_us23_runtime(
        dir.path(),
        "agy",
        Some(&agy_ok),
        Some(&cursor_ok),
        true,
    );
    // Remove synthetic signed-in override for agy so passive check_signed_in returns None
    // (simulating real cli_login without an env API key override).
    runtime
        .shared
        .signed_in_overrides_for_test
        .lock()
        .unwrap()
        .insert("agy".into(), None);

    let global = runtime.shared.settings_store.load().unwrap_or_default();
    let before = runtime.harness_readiness_entries(&global, None);
    assert_eq!(
        before.get("agy").and_then(|e| e.signed_in),
        None,
        "before ensure(), passive agy auth without an env API key should be None"
    );

    let opened = runtime.open("sess-obs-auth");
    assert!(opened.ok, "open agy failed: {opened:?}");

    // Switch to cursor-agent; agy is no longer active/ready, yet observed auth must stay Some(true).
    let sel = runtime.select("cursor-agent");
    assert!(sel.ok, "select cursor-agent failed: {sel:?}");

    let after_switch = runtime.harness_readiness_entries(&global, None);
    assert_eq!(
        after_switch.get("agy").and_then(|e| e.signed_in),
        Some(true),
        "observed agy auth must survive select(cursor-agent)"
    );
    assert!(runtime.shutdown(Duration::from_secs(2)));

    // Verify observed auth_required = Some(false) also survives harness switch.
    let dir2 = tempfile::tempdir().expect("tempdir 2");
    let (agy_no_browser, _) =
        write_us23_mock_script(dir2.path(), "mock-agy-nb", "auth_no_browser");
    let (rt2, _srv2) = build_us23_runtime(
        dir2.path(),
        "agy",
        Some(&agy_no_browser),
        Some(&cursor_ok),
        true,
    );
    rt2.shared
        .signed_in_overrides_for_test
        .lock()
        .unwrap()
        .insert("agy".into(), None);
    let failed_open = rt2.open("sess-obs-auth-fail");
    assert!(!failed_open.ok);
    assert_eq!(failed_open.reason.as_deref(), Some("auth_required"));
    assert!(rt2.select("cursor-agent").ok);
    let global2 = rt2.shared.settings_store.load().unwrap_or_default();
    let after_fail_switch = rt2.harness_readiness_entries(&global2, None);
    assert_eq!(
        after_fail_switch.get("agy").and_then(|e| e.signed_in),
        Some(false),
        "observed agy auth_required must remain Some(false) across harness switch"
    );
    assert!(rt2.shutdown(Duration::from_secs(2)));
}
