// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! US-18 acceptance tests:
//! (a) Partial `tool_call_update` preserves title & status + `turn_index`/`turnIndex` on ToolRow & Message
//! (b) `end_turn` settles lingering running tools with `turnIndex` intact across multi-turn chats
//! (c) `PROMPT_LIMIT` (64 KiB / 65,536 bytes) & `TEXT_LIMIT` (64,000 chars)
//! (d) Cold-restart `acp_resume` preserves secret-redacted `<=60`-char title & reapplies `selected_model`/`selected_options`
//! (e) Zero prompt / raw title / secret bytes enter PG `nous_events` (`/api/host-control/acp-activity`)

use super::super::protocol::{push_message_with_id, TEXT_LIMIT};
use super::super::thread_index::{
    compute_cwd_digest, now_iso8601_utc, safe_persisted_thread_title,
    sanitize_persisted_thread_title, ResumableThreadRow, ThreadIndexStore,
    MAX_PERSISTED_TITLE_CHARS,
};
use super::super::turn_settlement::merge_tool_call_update;
use super::super::*;

#[test]
fn spec_1a_partial_tool_call_update_preserves_title_and_turn_index_cross_platform() {
    let cwd = Path::new(".");
    let mut tools = Vec::new();
    let initial = merge_tool_call_update(
        &mut tools,
        &json!({
            "toolCallId": "read-calc-1",
            "kind": "read",
            "title": "Read calc.py",
            "status": "running",
            "locations": [{ "path": "calc.py" }]
        }),
        cwd,
        1,
    );
    assert_eq!(initial.title, "Read calc.py");
    assert_eq!(initial.name, "read");
    assert_eq!(initial.category, "read");
    assert_eq!(initial.status, "running");
    assert_eq!(initial.turn_index, 1);

    // Partial delta omitting `kind` and `title` must preserve "Read calc.py" and turn_index = 1.
    let updated = merge_tool_call_update(
        &mut tools,
        &json!({
            "toolCallId": "read-calc-1",
            "status": "completed"
        }),
        cwd,
        2,
    );
    assert_eq!(tools.len(), 1);
    assert_eq!(updated.title, "Read calc.py");
    assert_eq!(updated.name, "read");
    assert_eq!(updated.category, "read");
    assert_eq!(updated.status, "completed");
    assert_eq!(updated.turn_index, 1);

    // Trailing non-terminal update must never downgrade a terminal status.
    let late = merge_tool_call_update(
        &mut tools,
        &json!({
            "toolCallId": "read-calc-1",
            "status": "running"
        }),
        cwd,
        2,
    );
    assert_eq!(late.status, "completed");
    assert_eq!(tools[0].title, "Read calc.py");
    assert_eq!(tools[0].status, "completed");
    assert_eq!(tools[0].turn_index, 1);

    // Verify JSON wire serialization emits `turnIndex` on both ToolRow and Message.
    let tool_json = serde_json::to_value(&tools[0]).expect("serialize ToolRow");
    assert_eq!(tool_json["turnIndex"], 1);
    let msg = Message {
        role: "agent".into(),
        text: "Done".into(),
        message_id: Some("m-1".into()),
        turn_index: 2,
    };
    let msg_json = serde_json::to_value(&msg).expect("serialize Message");
    assert_eq!(msg_json["turnIndex"], 2);
}

#[test]
fn spec_2_prompt_and_text_limits_are_64k_cross_platform() {
    assert_eq!(PROMPT_LIMIT, 65_536);
    assert_eq!(TEXT_LIMIT, 64_000);

    let mut messages = Vec::new();
    let long_reply = "a".repeat(32_768);
    let t1 = push_message_with_id(&mut messages, "agent", &long_reply, None, 1);
    assert_eq!(t1, 1);
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].text.len(), 32_768);
    assert_eq!(messages[0].turn_index, 1);

    // Streaming another 32,000 chars onto the same turn caps cleanly at TEXT_LIMIT (64,000).
    let tail = "b".repeat(32_000);
    push_message_with_id(&mut messages, "agent", &tail, None, 1);
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].text.chars().count(), 64_000);

    // Adjacent `message_id: None` user prompts on distinct turns must NOT coalesce.
    let mut turns_msgs = Vec::new();
    push_message_with_id(&mut turns_msgs, "user", "Turn 1 prompt", None, 1);
    push_message_with_id(&mut turns_msgs, "user", "Turn 2 prompt", None, 2);
    assert_eq!(turns_msgs.len(), 2);
    assert_eq!(turns_msgs[0].turn_index, 1);
    assert_eq!(turns_msgs[1].turn_index, 2);

    // Prompt over PROMPT_LIMIT (65,537 bytes) is refused before locking runtime.
    let runtime = AcpRuntime::new();
    let oversized = "x".repeat(PROMPT_LIMIT + 1);
    let reply = runtime.prompt("exec.oversized", &oversized);
    assert!(!reply.ok);
    assert_eq!(reply.reason.as_deref(), Some("invalid_input"));
}

#[test]
fn spec_3_thread_index_title_redaction_and_options_sanitization_cross_platform() {
    assert_eq!(MAX_PERSISTED_TITLE_CHARS, 60);

    // Clean short title preserved verbatim.
    assert_eq!(
        sanitize_persisted_thread_title("Fix auth timeout in login handler", "cursor-agent"),
        "Fix auth timeout in login handler"
    );

    // Overlong title capped strictly at <= 60 chars.
    let overlong = "Refactor authentication middleware and add exhaustive integration tests across all crates";
    let clipped = sanitize_persisted_thread_title(overlong, "cursor-agent");
    assert!(clipped.chars().count() <= MAX_PERSISTED_TITLE_CHARS);
    assert!(clipped.starts_with("Refactor authentication middleware"));

    // Control chars, newlines, and bidi/zero-width format chars scrubbed.
    let dirty_ctrl = "Line 1\nLine 2\t\x00\u{202E}\u{200B}clean";
    let scrubbed = sanitize_persisted_thread_title(dirty_ctrl, "agy");
    assert_eq!(scrubbed, "Line 1 Line 2 clean");
    assert!(!scrubbed.chars().any(char::is_control));

    // Secret tokens, Bearer credentials, secret assignments, PEM blocks, and raw paths redacted.
    let sk_fixture = concat!("sk-", "1234567890abcdef");
    let with_sk = sanitize_persisted_thread_title(
        &format!("Debug crash with {sk_fixture} in login"),
        "cursor-agent",
    );
    assert!(!with_sk.contains(sk_fixture));
    assert!(with_sk.contains("[REDACTED]"));
    assert!(with_sk.contains("Debug crash"));

    let jwt_fixture = concat!("eyJhbGci", "OiJIUzI1NiJ9.payload123.sig456");
    let with_bearer = sanitize_persisted_thread_title(
        &format!("Inspect Bearer {jwt_fixture} failure"),
        "cursor-agent",
    );
    assert!(!with_bearer.contains("eyJhbGci"));
    assert!(with_bearer.contains("[REDACTED]"));

    let xai_fixture = concat!("xai-", "secret9876543210");
    let with_assign =
        sanitize_persisted_thread_title(&format!("Run with API_KEY={xai_fixture} now"), "agy");
    assert!(!with_assign.contains(xai_fixture));
    assert!(with_assign.contains("[REDACTED]"));

    // Important 1 (1): compact JSON and colon-delimited tokens without `=`.
    let compact_json_prompt = format!(r#"Fix 401 for {{"apiKey":"{sk_fixture}"}}"#);
    let compact_json_title = sanitize_persisted_thread_title(&compact_json_prompt, "cursor-agent");
    assert!(!compact_json_title.contains(sk_fixture), "{compact_json_title}");
    assert!(compact_json_title.contains("[REDACTED]"), "{compact_json_title}");
    assert!(compact_json_title.contains("Fix 401"), "{compact_json_title}");

    let colon_header_prompt = format!("curl -H x-api-key:{sk_fixture}");
    let colon_header_title = sanitize_persisted_thread_title(&colon_header_prompt, "cursor-agent");
    assert!(!colon_header_title.contains(sk_fixture), "{colon_header_title}");
    assert!(colon_header_title.contains("[REDACTED]"), "{colon_header_title}");

    // Important 1 (2): multi-parameter URL with earlier `=` before secret param.
    let sk_live_fake = concat!("sk-", "liveFAKE1234567890");
    let multi_param_url =
        format!("Debug https://api.acme.io/v1?page=1&api_key={sk_live_fake}");
    let url_title = sanitize_persisted_thread_title(&multi_param_url, "cursor-agent");
    assert!(!url_title.contains(sk_live_fake), "{url_title}");
    assert!(url_title.contains("[REDACTED]"), "{url_title}");
    assert!(url_title.contains("Debug"), "{url_title}");
    // Benign URL with port stays intact.
    assert_eq!(
        sanitize_persisted_thread_title("Inspect https://api.acme.io:8443/v1 health", "cursor-agent"),
        "Inspect https://api.acme.io:8443/v1 health"
    );

    // Important 1 (3): colon-separated key/value pairs & `Authorization=Bearer`.
    let fake_pw = concat!("FakeTest", "Password99!");
    let with_pw = sanitize_persisted_thread_title(
        &format!("Login fails with password: {fake_pw}"),
        "cursor-agent",
    );
    assert!(!with_pw.contains(fake_pw), "{with_pw}");
    assert!(with_pw.contains("[REDACTED]"), "{with_pw}");
    assert!(with_pw.contains("Login fails"), "{with_pw}");

    let fake_opaque = concat!("myCustomFake", "Secret98765");
    let spaced_json = sanitize_persisted_thread_title(
        &format!(r#"Fix {{"apiKey": "{fake_opaque}"}}"#),
        "cursor-agent",
    );
    assert!(!spaced_json.contains(fake_opaque), "{spaced_json}");
    assert!(spaced_json.contains("[REDACTED]"), "{spaced_json}");

    let fake_bearer = concat!("myOpaqueFake", "Token98765");
    let auth_eq_bearer = sanitize_persisted_thread_title(
        &format!("Fix Authorization=Bearer {fake_bearer} error"),
        "cursor-agent",
    );
    assert!(!auth_eq_bearer.contains(fake_bearer), "{auth_eq_bearer}");
    assert!(auth_eq_bearer.contains("[REDACTED]"), "{auth_eq_bearer}");
    assert!(auth_eq_bearer.contains("Fix"), "{auth_eq_bearer}");

    let colon_bearer = sanitize_persisted_thread_title(
        &format!("Check token: Bearer {fake_bearer} auth"),
        "cursor-agent",
    );
    assert!(!colon_bearer.contains(fake_bearer), "{colon_bearer}");
    assert!(colon_bearer.contains("[REDACTED]"), "{colon_bearer}");

    // Important 1 (4): modern token prefixes (`github_pat_`, `ghr_`, `xoxa-`/`xoxr-`/`xoxs-`, `ASIA`).
    let modern_fake_tokens = [
        concat!("github_pat_", "11FAKE00000000000000_FAKE00000000000000"),
        concat!("ghr_", "FAKE00000000000000"),
        concat!("xoxa-", "fake-000000000000"),
        concat!("xoxr-", "fake-000000000000"),
        concat!("xoxs-", "fake-000000000000"),
        concat!("ASIA", "FAKE000000000000"),
    ];
    for fake_tok in modern_fake_tokens {
        let sanitized =
            sanitize_persisted_thread_title(&format!("Rotate {fake_tok} credential"), "agy");
        assert!(!sanitized.contains(fake_tok), "leaked {fake_tok} in {sanitized}");
        assert!(sanitized.contains("[REDACTED]"), "{sanitized}");
    }

    let with_path = sanitize_persisted_thread_title(
        "Inspect /tmp/secret-workspace/app.rs and C:\\Users\\dev\\priv.txt",
        "cursor-agent",
    );
    assert!(!with_path.contains("/tmp/secret-workspace"));
    assert!(!with_path.contains("C:\\Users\\dev"));
    assert!(with_path.contains("[path]"));

    // Pure secret, PEM, empty, or generic "New thread" falls back to harness default title.
    assert_eq!(
        sanitize_persisted_thread_title(sk_fixture, "cursor-agent"),
        safe_persisted_thread_title("cursor-agent")
    );
    let pem_fixture = concat!(
        "-----BEGIN ",
        "RSA PRIVATE KEY-----\nMIIE...\n-----END ",
        "RSA PRIVATE KEY-----"
    );
    assert_eq!(
        sanitize_persisted_thread_title(pem_fixture, "agy"),
        safe_persisted_thread_title("agy")
    );
    assert_eq!(
        sanitize_persisted_thread_title("New thread", "cursor-agent"),
        safe_persisted_thread_title("cursor-agent")
    );

    // Round-trip persistence of selected_model & selected_options, stripping invalid/forbidden entries.
    let dir = tempfile::tempdir().expect("tempdir");
    let ws = dir.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let store = ThreadIndexStore::new(dir.path().join("acp-thread-index.json"));

    let mut opts = BTreeMap::new();
    opts.insert("thought_level".into(), "high".into());
    opts.insert("bad_secret".into(), sk_fixture.into());
    opts.insert("mode".into(), "bypassPermissions".into());
    let ghp_fixture = concat!("ghp_", "abcdef1234567890");
    store
        .upsert(ResumableThreadRow {
            execution_id: "exec.claude.san".into(),
            harness: "claude-code".into(),
            acp_session_id: "sess-claude-1".into(),
            cwd_digest: compute_cwd_digest(&ws),
            title: format!("Check claude session with {ghp_fixture}"),
            status: "waiting".into(),
            base_sha: None,
            head_sha: None,
            selected_model: Some("claude-sonnet-4".into()),
            selected_options: opts,
            active_source: ActiveSource::CliLogin,
            updated_at: now_iso8601_utc(),
        })
        .expect("upsert");

    let loaded = store.find_for_cwd("exec.claude.san", &ws).expect("found");
    assert_eq!(loaded.title, "Check claude session with [REDACTED]");
    assert_eq!(loaded.selected_model.as_deref(), Some("claude-sonnet-4"));
    assert_eq!(
        loaded.selected_options.get("thought_level").map(String::as_str),
        Some("high")
    );
    assert!(!loaded.selected_options.contains_key("bad_secret"));
    assert!(
        !loaded.selected_options.contains_key("mode"),
        "forbidden claude bypassPermissions mode must be stripped from thread index"
    );

    // Legacy v1 JSON without `selectedModel` or `selectedOptions` still loads cleanly.
    let legacy_path = dir.path().join("legacy-index.json");
    std::fs::write(
        &legacy_path,
        serde_json::to_vec(&json!({
            "version": 1,
            "entries": [{
                "executionId": "exec.legacy.1",
                "harness": "cursor-agent",
                "acpSessionId": "sess-legacy",
                "cwdDigest": compute_cwd_digest(&ws),
                "title": "Cursor session",
                "status": "waiting",
                "activeSource": "cli_login",
                "updatedAt": "2026-12-08T00:00:00.000Z"
            }]
        }))
        .unwrap(),
    )
    .unwrap();
    let legacy_store = ThreadIndexStore::new(legacy_path);
    let legacy_row = legacy_store
        .find_for_cwd("exec.legacy.1", &ws)
        .expect("legacy row loads");
    assert_eq!(legacy_row.selected_model, None);
    assert!(legacy_row.selected_options.is_empty());
}

#[cfg(unix)]
mod unix_integration {
    use super::*;
    use std::io::{Read, Write};
    use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
    use std::os::unix::fs::PermissionsExt;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    struct CapturingAuthorityServer {
        stop: Arc<AtomicBool>,
        addr: SocketAddr,
        endpoint_file: PathBuf,
        captured_http_bodies: Arc<Mutex<Vec<(String, String)>>>,
    }

    impl Drop for CapturingAuthorityServer {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            let _ = TcpStream::connect(self.addr);
        }
    }

    fn spawn_capturing_authority(dir: &Path) -> CapturingAuthorityServer {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind capturing server");
        let addr = listener.local_addr().expect("local addr");
        let endpoint_file = dir.join("host-endpoint.json");
        std::fs::write(
            &endpoint_file,
            serde_json::to_vec(&json!({
                "bind": "127.0.0.1",
                "port": addr.port(),
                "token": "us18-capture-token",
            }))
            .unwrap(),
        )
        .unwrap();

        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = Arc::clone(&stop);
        let counter = Arc::new(AtomicUsize::new(1));
        let captured = Arc::new(Mutex::new(Vec::<(String, String)>::new()));
        let captured_bg = Arc::clone(&captured);

        std::thread::spawn(move || {
            for incoming in listener.incoming() {
                if stop_bg.load(Ordering::Relaxed) {
                    break;
                }
                let Ok(mut stream) = incoming else { break };
                if stop_bg.load(Ordering::Relaxed) {
                    break;
                }
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut raw = Vec::new();
                let mut header_end = None;
                let mut content_length = 0usize;
                let mut chunk = [0u8; 4096];
                while let Ok(n) = stream.read(&mut chunk) {
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&chunk[..n]);
                    if header_end.is_none()
                        && let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = Some(pos + 4);
                            let headers = String::from_utf8_lossy(&raw[..pos]);
                            for line in headers.lines() {
                                if let Some((k, v)) = line.split_once(':')
                                    && k.trim().eq_ignore_ascii_case("content-length") {
                                        content_length = v.trim().parse().unwrap_or(0);
                                    }
                            }
                        }
                    if let Some(end) = header_end
                        && raw.len() >= end + content_length {
                            break;
                        }
                }
                let req = String::from_utf8_lossy(&raw);
                let first_line = req.lines().next().unwrap_or("").to_string();
                let body_str = header_end
                    .map(|end| String::from_utf8_lossy(&raw[end..]).into_owned())
                    .unwrap_or_default();
                if let Ok(mut log) = captured_bg.lock() {
                    log.push((first_line.clone(), body_str));
                }
                let (code, body) = if first_line.starts_with("POST /api/host-control/session/start ")
                {
                    let seq = counter.fetch_add(1, Ordering::SeqCst);
                    (
                        200,
                        format!(
                            r#"{{"status":"started","executionId":"us18.exec.{seq:02}","taskId":"us18.task.{seq:02}"}}"#
                        ),
                    )
                } else if first_line.starts_with("POST /api/host-control/acp-activity ") {
                    (200, r#"{"ok":true}"#.to_string())
                } else {
                    (
                        404,
                        r#"{"status":"refused","reason":"not_admitted"}"#.to_string(),
                    )
                };
                let resp = format!(
                    "HTTP/1.1 {code} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
            }
        });

        CapturingAuthorityServer {
            stop,
            addr,
            endpoint_file,
            captured_http_bodies: captured,
        }
    }

    fn write_us18_mock_script(dir: &Path, name: &str, mode: &str) -> PathBuf {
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
rl.on('line', (line) => {{
  if (!line.trim()) return;
  let msg;
  try {{ msg = JSON.parse(line); }} catch {{ return; }}
  const method = msg.method;
  if (typeof method === 'string') {{
    fs.appendFileSync(logPath, method + ':' + JSON.stringify(msg.params || {{}}) + '\n');
  }}
  if (method === 'initialize') {{
    send({{ jsonrpc: '2.0', id: msg.id, result: {{ protocolVersion: 1, authMethods: [{{ id: 'cursor_login' }}, {{ id: 'oauth-personal' }}] }} }});
  }} else if (method === 'authenticate') {{
    send({{ jsonrpc: '2.0', id: msg.id, result: {{}} }});
  }} else if (method === 'session/new') {{
    sessionCount += 1;
    const sid = mode + '-sess-' + sessionCount;
    const opts = mode === 'agy_models'
      ? [
          {{
            id: 'model', name: 'Model', category: 'model', type: 'select',
            currentValue: 'gemini-2.5-pro',
            options: [
              {{ value: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }},
              {{ value: 'claude-sonnet-4', name: 'Claude Sonnet 4' }}
            ]
          }},
          {{
            id: 'thought_level', name: 'Thought Level', category: 'thought_level', type: 'select',
            currentValue: 'medium',
            options: [
              {{ value: 'low', name: 'Low' }},
              {{ value: 'medium', name: 'Medium' }},
              {{ value: 'high', name: 'High' }}
            ]
          }}
        ]
      : [
          {{
            id: 'model', name: 'Model', category: 'model', type: 'select',
            currentValue: 'composer-1',
            options: [
              {{ value: 'composer-1', name: 'Composer 1' }},
              {{ value: 'gpt-5-pro', name: 'GPT-5 Pro' }}
            ]
          }},
          {{
            id: 'thought_level', name: 'Thought Level', category: 'thought_level', type: 'select',
            currentValue: 'medium',
            options: [
              {{ value: 'low', name: 'Low' }},
              {{ value: 'medium', name: 'Medium' }},
              {{ value: 'high', name: 'High' }}
            ]
          }}
        ];
    send({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: sid, configOptions: opts }} }});
  }} else if (method === 'session/load') {{
    if (mode === 'cursor_models_load_fails') {{
      send({{ jsonrpc: '2.0', id: msg.id, error: {{ code: -32601, message: 'session/load unsupported' }} }});
      return;
    }}
    const sid = (msg.params && msg.params.sessionId) || 'loaded-sess';
    const opts = mode === 'agy_models'
      ? [
          {{
            id: 'model', name: 'Model', category: 'model', type: 'select',
            currentValue: 'gemini-2.5-pro',
            options: [
              {{ value: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }},
              {{ value: 'claude-sonnet-4', name: 'Claude Sonnet 4' }}
            ]
          }},
          {{
            id: 'thought_level', name: 'Thought Level', category: 'thought_level', type: 'select',
            currentValue: 'medium',
            options: [
              {{ value: 'low', name: 'Low' }},
              {{ value: 'medium', name: 'Medium' }},
              {{ value: 'high', name: 'High' }}
            ]
          }}
        ]
      : [
          {{
            id: 'model', name: 'Model', category: 'model', type: 'select',
            currentValue: 'composer-1',
            options: [
              {{ value: 'composer-1', name: 'Composer 1' }},
              {{ value: 'gpt-5-pro', name: 'GPT-5 Pro' }}
            ]
          }},
          {{
            id: 'thought_level', name: 'Thought Level', category: 'thought_level', type: 'select',
            currentValue: 'medium',
            options: [
              {{ value: 'low', name: 'Low' }},
              {{ value: 'medium', name: 'Medium' }},
              {{ value: 'high', name: 'High' }}
            ]
          }}
        ];
    send({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: sid, configOptions: opts }} }});
  }} else if (method === 'session/set_config_option') {{
    send({{ jsonrpc: '2.0', id: msg.id, result: {{}} }});
  }} else if (method === 'session/prompt') {{
    promptCount += 1;
    const sid = (msg.params && msg.params.sessionId) || 'sess';
    const blocks = (msg.params && Array.isArray(msg.params.prompt)) ? msg.params.prompt : [];
    const lastText = blocks.length > 0 ? String(blocks[blocks.length - 1].text || '') : '';
    if (mode === 'multi_turn_tools') {{
      if (promptCount === 1) {{
        send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call', toolCallId: 'calc-read-1', kind: 'read', title: 'Read calc.py', status: 'running', locations: [{{ path: 'calc.py' }}] }} }} }});
        send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call_update', toolCallId: 'calc-read-1', status: 'completed' }} }} }});
        send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call', toolCallId: 'pytest-linger-1', kind: 'execute', title: 'Run pytest', status: 'running' }} }} }});
        send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_message_chunk', messageId: 'm-t1', content: {{ type: 'text', text: 'Turn 1 complete' }} }} }} }});
      }} else {{
        send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call', toolCallId: 'calc-edit-2', kind: 'edit', title: 'Edit calc.py', status: 'in_progress', locations: [{{ path: 'calc.py' }}] }} }} }});
        send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call_update', toolCallId: 'calc-edit-2', status: 'completed' }} }} }});
        send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_message_chunk', messageId: 'm-t2', content: {{ type: 'text', text: 'Turn 2 complete' }} }} }} }});
      }}
      send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
    }} else if (mode === 'large_caps') {{
      const bigReply = 'R'.repeat(40000) + ':received=' + Buffer.byteLength(lastText, 'utf8');
      send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_message_chunk', messageId: 'm-big-' + promptCount, content: {{ type: 'text', text: bigReply }} }} }} }});
      send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
    }} else {{
      send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_message_chunk', messageId: 'm-std-' + promptCount, content: {{ type: 'text', text: 'ASSISTANT_PRIVATE_REPLY_SENTINEL_7744' }} }} }} }});
      send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
    }}
  }}
}});
"#,
            mode = mode,
            log_lit = log_path.to_string_lossy()
        );
        std::fs::write(&script_path, body).expect("write mock script");
        let mut perms = std::fs::metadata(&script_path).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script_path, perms).unwrap();
        script_path
    }

    fn build_runtime(
        dir: &Path,
        ws: &Path,
        endpoint_file: &Path,
        harness: &str,
        script: &Path,
        hide_third_party_agy: bool,
    ) -> Arc<AcpRuntime> {
        let store = SettingsStore::new(dir.join("settings.json"));
        let mut settings = GlobalSettings {
            hide_third_party_agy_models: hide_third_party_agy,
            ..Default::default()
        };
        settings
            .providers
            .get_mut(harness)
            .expect("provider")
            .binary_path = script.to_string_lossy().into_owned();
        store.save(&settings).expect("save settings");

        let runtime = AcpRuntime::with_stores(
            store,
            ThreadIndexStore::new(dir.join("acp-thread-index.json")),
            Arc::new(crate::keychain::InMemoryKeychain::new()),
        );
        {
            let mut rt = runtime.shared.runtime.lock().unwrap();
            rt.meta.harness = harness.into();
            rt.meta.cwd = ws.to_path_buf();
        }
        *runtime.shared.admission_endpoint_for_test.lock().unwrap() =
            Some(endpoint_file.to_path_buf());
        runtime
            .shared
            .signed_in_overrides_for_test
            .lock()
            .unwrap()
            .insert(harness.into(), Some(true));
        runtime
    }

    #[test]
    fn spec_1a_1b_multi_turn_tool_rows_turn_index_and_end_turn_settlement() {
        let dir = tempfile::tempdir().expect("tempdir");
        let ws = dir.path().join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        let authority = spawn_capturing_authority(dir.path());
        let script = write_us18_mock_script(dir.path(), "mock-multi-turn", "multi_turn_tools");
        let runtime = build_runtime(
            dir.path(),
            &ws,
            &authority.endpoint_file,
            "cursor-agent",
            &script,
            false,
        );

        let opened = runtime.open("sess.us18.tools");
        assert!(opened.ok, "{opened:?}");
        let exec_id = opened.execution_id.unwrap();

        let t1 = runtime.prompt(&exec_id, "Read calc.py and run tests");
        assert!(t1.ok, "{t1:?}");
        let t2 = runtime.prompt(&exec_id, "Now edit calc.py");
        assert!(t2.ok, "{t2:?}");

        let snap = runtime
            .threads()
            .into_iter()
            .find(|t| t.execution_id == exec_id)
            .expect("thread snapshot");

        // (a) Partial `tool_call_update` preserved "Read calc.py" + "completed" on turn 1.
        let read_tool = snap
            .tools
            .iter()
            .find(|t| t.id == "calc-read-1")
            .expect("calc-read-1");
        assert_eq!(read_tool.title, "Read calc.py");
        assert_eq!(read_tool.status, "completed");
        assert_eq!(read_tool.turn_index, 1);

        // (b) Lingering running tool from turn 1 settled to "completed" at end_turn on turn 1.
        let linger_tool = snap
            .tools
            .iter()
            .find(|t| t.id == "pytest-linger-1")
            .expect("pytest-linger-1");
        assert_eq!(linger_tool.title, "Run pytest");
        assert_eq!(linger_tool.status, "completed");
        assert_eq!(linger_tool.turn_index, 1);

        // Turn 2 tool carries turn_index == 2 without shifting turn 1 tools.
        let edit_tool = snap
            .tools
            .iter()
            .find(|t| t.id == "calc-edit-2")
            .expect("calc-edit-2");
        assert_eq!(edit_tool.title, "Edit calc.py");
        assert_eq!(edit_tool.status, "completed");
        assert_eq!(edit_tool.turn_index, 2);

        // Messages carry exact turn_index values (turn 1 vs turn 2).
        let t1_msgs: Vec<&Message> = snap.messages.iter().filter(|m| m.turn_index == 1).collect();
        let t2_msgs: Vec<&Message> = snap.messages.iter().filter(|m| m.turn_index == 2).collect();
        assert_eq!(t1_msgs.len(), 2);
        assert_eq!(t1_msgs[0].role, "user");
        assert_eq!(t1_msgs[1].text, "Turn 1 complete");
        assert_eq!(t2_msgs.len(), 2);
        assert_eq!(t2_msgs[0].role, "user");
        assert_eq!(t2_msgs[1].text, "Turn 2 complete");

        // Emitted UI events include camelCase `turnIndex` for messages, live tools, and settled tools.
        let emitted = runtime.shared.emitted_for_test.lock().unwrap().clone();
        assert!(emitted.iter().any(|ev| {
            ev["kind"] == "tool"
                && ev["toolId"] == "calc-read-1"
                && ev["title"] == "Read calc.py"
                && ev["status"] == "completed"
                && ev["turnIndex"] == 1
        }));
        assert!(emitted.iter().any(|ev| {
            ev["kind"] == "tool"
                && ev["toolId"] == "pytest-linger-1"
                && ev["status"] == "completed"
                && ev["turnIndex"] == 1
        }));
        assert!(emitted.iter().any(|ev| {
            ev["kind"] == "tool"
                && ev["toolId"] == "calc-edit-2"
                && ev["status"] == "completed"
                && ev["turnIndex"] == 2
        }));
        assert!(emitted.iter().any(|ev| {
            ev["kind"] == "message" && ev["role"] == "agent" && ev["turnIndex"] == 2
        }));

        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    #[test]
    fn spec_2c_32k_and_64k_prompt_and_40k_reply_succeed() {
        let dir = tempfile::tempdir().expect("tempdir");
        let ws = dir.path().join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        let authority = spawn_capturing_authority(dir.path());
        let script = write_us18_mock_script(dir.path(), "mock-large-caps", "large_caps");
        let runtime = build_runtime(
            dir.path(),
            &ws,
            &authority.endpoint_file,
            "cursor-agent",
            &script,
            false,
        );

        let opened = runtime.open("sess.us18.caps");
        assert!(opened.ok, "{opened:?}");
        let exec_id = opened.execution_id.unwrap();

        // 32 KiB prompt succeeds and receives 40,000+ char reply intact (not truncated at 8,000).
        let prompt_32k = "P".repeat(32 * 1024);
        let r32 = runtime.prompt(&exec_id, &prompt_32k);
        assert!(r32.ok, "32 KiB prompt must succeed: {r32:?}");

        let snap = runtime
            .threads()
            .into_iter()
            .find(|t| t.execution_id == exec_id)
            .expect("thread");
        let reply_msg = snap
            .messages
            .iter()
            .find(|m| m.role == "agent")
            .expect("agent reply");
        assert!(
            reply_msg.text.ends_with(":received=32768"),
            "40K+ reply must not truncate at 8,000 chars (len={})",
            reply_msg.text.len()
        );
        assert!(reply_msg.text.len() > 40_000);

        // Exact 64 KiB (65,536 bytes) boundary prompt succeeds.
        let prompt_64k = "Q".repeat(65_536);
        let r64 = runtime.prompt(&exec_id, &prompt_64k);
        assert!(r64.ok, "64 KiB boundary prompt must succeed: {r64:?}");

        // 65,537 bytes fails closed with `invalid_input`.
        let prompt_over = "Z".repeat(65_537);
        let r_over = runtime.prompt(&exec_id, &prompt_over);
        assert!(!r_over.ok);
        assert_eq!(r_over.reason.as_deref(), Some("invalid_input"));

        assert!(runtime.shutdown(Duration::from_secs(2)));
    }

    #[test]
    fn spec_3d_3e_cold_restart_preserves_title_reapplies_model_and_writes_zero_prompt_bytes_to_pg()
    {
        let dir = tempfile::tempdir().expect("tempdir");
        let ws = dir.path().join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        let authority = spawn_capturing_authority(dir.path());
        let script = write_us18_mock_script(dir.path(), "mock-resume-meta", "cursor_models");
        let index_path = dir.path().join("acp-thread-index.json");

        let secret_token = concat!("sk-", "live9876543210abcdef");
        let body_sentinel = "RAW_PROMPT_BODY_NEVER_IN_PG_OR_INDEX_442211";
        let prompt_text = format!(
            "Refactor auth verifier with {secret_token} for login — full body details: {body_sentinel}"
        );

        let exec_id = {
            let rt1 = build_runtime(
                dir.path(),
                &ws,
                &authority.endpoint_file,
                "cursor-agent",
                &script,
                false,
            );
            let opened = rt1.open("sess.us18.resume");
            assert!(opened.ok, "{opened:?}");
            let eid = opened.execution_id.unwrap();

            let set_m = rt1.set_option(&eid, "model", "gpt-5-pro");
            assert!(set_m.ok, "set_option model failed: {set_m:?}");
            let set_t = rt1.set_option(&eid, "thought_level", "high");
            assert!(set_t.ok, "set_option thought_level failed: {set_t:?}");

            let turned = rt1.prompt(&eid, &prompt_text);
            assert!(turned.ok, "prompt failed: {turned:?}");

            // Check in-memory recorded_for_test carries zero prompt/title/secret/reply bytes.
            let rec1 = serde_json::to_string(&*rt1.shared.recorded_for_test.lock().unwrap())
                .expect("serialize rec1");
            for forbidden in [
                secret_token,
                body_sentinel,
                "Refactor auth verifier",
                "ASSISTANT_PRIVATE_REPLY_SENTINEL_7744",
            ] {
                assert!(
                    !rec1.contains(forbidden),
                    "PG nous_events record leaked {forbidden:?}: {rec1}"
                );
            }
            assert!(rt1.shutdown(Duration::from_secs(2)));
            eid
        };

        // Verify local acp-thread-index.json has redacted <=60-char title + model/options,
        // and ZERO raw secret, full prompt tail, or assistant reply.
        let disk_json = std::fs::read_to_string(&index_path).expect("read thread index");
        assert!(!disk_json.contains(secret_token));
        assert!(!disk_json.contains(body_sentinel));
        assert!(!disk_json.contains("ASSISTANT_PRIVATE_REPLY_SENTINEL_7744"));
        assert!(disk_json.contains("\"selectedModel\": \"gpt-5-pro\""));
        assert!(disk_json.contains("\"thought_level\": \"high\""));

        // Clear mock method log before cold restart so we assert fresh post-load RPCs cleanly.
        let method_log_path = dir.path().join("mock-resume-meta.methods.log");
        std::fs::write(&method_log_path, "").expect("clear methods log");

        // Cold restart: fresh AcpRuntime with empty RAM threads.
        let rt2 = build_runtime(
            dir.path(),
            &ws,
            &authority.endpoint_file,
            "cursor-agent",
            &script,
            false,
        );
        assert!(rt2.threads().is_empty());

        let resumable = rt2.list_resumable();
        assert_eq!(resumable.len(), 1);
        assert_eq!(resumable[0].execution_id, exec_id);
        assert!(resumable[0].title.starts_with("Refactor auth verifier with [REDACTED]"));
        assert!(resumable[0].title.chars().count() <= MAX_PERSISTED_TITLE_CHARS);
        assert_eq!(resumable[0].selected_model.as_deref(), Some("gpt-5-pro"));
        assert_eq!(
            resumable[0]
                .selected_options
                .get("thought_level")
                .map(String::as_str),
            Some("high")
        );

        let resumed = rt2.resume(&exec_id);
        assert!(resumed.ok, "cold-restart resume failed: {resumed:?}");

        // Verify wire RPCs after session/load reapplied both `model` and `thought_level`.
        let post_restart_log = std::fs::read_to_string(&method_log_path).expect("read log");
        let load_pos = post_restart_log
            .find("session/load:")
            .expect("session/load called");
        let set_model_pos = post_restart_log
            .find(r#"session/set_config_option:{"configId":"model","sessionId":"cursor_models-sess-1","value":"gpt-5-pro"}"#)
            .expect("selected_model reapplied via session/set_config_option");
        let set_thought_pos = post_restart_log
            .find(r#"session/set_config_option:{"configId":"thought_level","sessionId":"cursor_models-sess-1","value":"high"}"#)
            .expect("selected_options reapplied via session/set_config_option");
        assert!(
            set_model_pos > load_pos && set_thought_pos > load_pos,
            "reapply RPCs must execute strictly after session/load: {post_restart_log}"
        );

        // Restored thread snapshot carries preserved title & reapplied config options.
        let snap2 = rt2
            .threads()
            .into_iter()
            .find(|t| t.execution_id == exec_id)
            .expect("restored snapshot");
        assert_eq!(snap2.title, resumable[0].title);
        assert_eq!(rt2.model_state().current, "gpt-5-pro");
        assert_eq!(
            snap2
                .config_options
                .iter()
                .find(|opt| opt.id == "model")
                .and_then(|opt| opt.current_value.as_deref()),
            Some("gpt-5-pro")
        );
        assert_eq!(
            snap2
                .config_options
                .iter()
                .find(|opt| opt.id == "thought_level")
                .and_then(|opt| opt.current_value.as_deref()),
            Some("high")
        );

        // (e) Assert ZERO raw prompt, title, secret, or reply bytes ever crossed HTTP to
        // `/api/host-control/acp-activity` or `/api/host-control/session/start` (PG `nous_events`).
        let http_log = authority.captured_http_bodies.lock().unwrap().clone();
        assert!(
            http_log
                .iter()
                .any(|(req, _)| req.starts_with("POST /api/host-control/acp-activity ")),
            "expected durable activity POSTs to be captured"
        );
        for (req_line, req_body) in &http_log {
            for forbidden in [
                secret_token,
                body_sentinel,
                "Refactor auth verifier",
                "ASSISTANT_PRIVATE_REPLY_SENTINEL_7744",
                &prompt_text,
            ] {
                assert!(
                    !req_body.contains(forbidden),
                    "PG nous_events HTTP ingress ({req_line}) leaked {forbidden:?}: {req_body}"
                );
            }
        }
        let rec2 = serde_json::to_string(&*rt2.shared.recorded_for_test.lock().unwrap())
            .expect("serialize rec2");
        for forbidden in [
            secret_token,
            body_sentinel,
            "Refactor auth verifier",
            "ASSISTANT_PRIVATE_REPLY_SENTINEL_7744",
        ] {
            assert!(
                !rec2.contains(forbidden),
                "post-resume PG nous_events record leaked {forbidden:?}: {rec2}"
            );
        }

        assert!(rt2.shutdown(Duration::from_secs(2)));
    }

    #[test]
    fn spec_3d_cold_restart_resume_respects_agy_hide_third_party_policy() {
        let dir = tempfile::tempdir().expect("tempdir");
        let ws = dir.path().join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        let authority = spawn_capturing_authority(dir.path());
        let script = write_us18_mock_script(dir.path(), "mock-agy-hide", "agy_models");

        // Seed an index row whose persisted `selected_model` is a third-party `claude-*` model,
        // while `hide_third_party_agy_models = true` is now active in settings.
        let index_store = ThreadIndexStore::new(dir.path().join("acp-thread-index.json"));
        let mut opts = BTreeMap::new();
        opts.insert("thought_level".into(), "high".into());
        index_store
            .upsert(ResumableThreadRow {
                execution_id: "exec.agy.hidden".into(),
                harness: "agy".into(),
                acp_session_id: "agy-sess-hidden".into(),
                cwd_digest: compute_cwd_digest(&ws),
                title: "Agy hidden claude guard".into(),
                status: "waiting".into(),
                base_sha: None,
                head_sha: None,
                selected_model: Some("claude-sonnet-4".into()),
                selected_options: opts,
                active_source: ActiveSource::CliLogin,
                updated_at: now_iso8601_utc(),
            })
            .expect("seed index");

        let rt = build_runtime(
            dir.path(),
            &ws,
            &authority.endpoint_file,
            "agy",
            &script,
            true,
        );
        let resumed = rt.resume("exec.agy.hidden");
        assert!(resumed.ok, "resume must still succeed: {resumed:?}");

        let log = std::fs::read_to_string(dir.path().join("mock-agy-hide.methods.log"))
            .expect("read log");
        assert!(
            !log.contains("claude-sonnet-4"),
            "OQ-2: hidden third-party claude model must NOT be reapplied on agy resume: {log}"
        );
        assert!(
            log.contains(r#"session/set_config_option:{"configId":"thought_level","sessionId":"agy-sess-hidden","value":"high"}"#),
            "non-hidden thought_level option must still be reapplied: {log}"
        );
        assert!(rt.shutdown(Duration::from_secs(2)));
    }

    #[test]
    fn spec_4_recover_session_after_kill_reapplies_persisted_model_and_options_on_load_and_new() {
        // Case A: `session/load` recovery branch after child kill.
        {
            let dir = tempfile::tempdir().expect("tempdir");
            let ws = dir.path().join("ws");
            std::fs::create_dir_all(&ws).unwrap();
            let authority = spawn_capturing_authority(dir.path());
            let script = write_us18_mock_script(dir.path(), "mock-kill-load", "cursor_models");
            let runtime = build_runtime(
                dir.path(),
                &ws,
                &authority.endpoint_file,
                "cursor-agent",
                &script,
                false,
            );

            let opened = runtime.open("sess.us18.kill.load");
            assert!(opened.ok, "{opened:?}");
            let exec_id = opened.execution_id.unwrap();

            assert!(runtime.set_option(&exec_id, "model", "gpt-5-pro").ok);
            assert!(runtime.set_option(&exec_id, "thought_level", "high").ok);
            assert!(runtime.prompt(&exec_id, "Initial turn before kill").ok);

            // Simulate unresponsive child kill marking all threads for recovery.
            runtime.kill_unresponsive_child_and_mark_recovery();
            assert!(!runtime.is_child_running());

            let method_log_path = dir.path().join("mock-kill-load.methods.log");
            std::fs::write(&method_log_path, "").expect("clear log");
            runtime.shared.emitted_for_test.lock().unwrap().clear();

            // Next prompt triggers `recover_session_after_kill` -> `session/load`.
            let after_kill = runtime.prompt(&exec_id, "Follow-up turn after kill");
            assert!(after_kill.ok, "recovery prompt failed: {after_kill:?}");

            let log = std::fs::read_to_string(&method_log_path).expect("read log");
            let load_pos = log.find("session/load:").expect("session/load called");
            let model_pos = log
                .find(r#"session/set_config_option:{"configId":"model","sessionId":"cursor_models-sess-1","value":"gpt-5-pro"}"#)
                .expect("model reapplied after session/load");
            let thought_pos = log
                .find(r#"session/set_config_option:{"configId":"thought_level","sessionId":"cursor_models-sess-1","value":"high"}"#)
                .expect("thought_level reapplied after session/load");
            let prompt_pos = log.find("session/prompt:").expect("prompt sent after recovery");
            assert!(
                load_pos < model_pos && load_pos < thought_pos && model_pos < prompt_pos && thought_pos < prompt_pos,
                "reapply RPCs must execute between session/load and session/prompt: {log}"
            );

            assert_eq!(runtime.model_state().current, "gpt-5-pro");
            let snap = runtime
                .threads()
                .into_iter()
                .find(|t| t.execution_id == exec_id)
                .expect("thread snapshot");
            assert_eq!(
                snap.config_options
                    .iter()
                    .find(|opt| opt.id == "model")
                    .and_then(|opt| opt.current_value.as_deref()),
                Some("gpt-5-pro")
            );
            assert_eq!(
                snap.config_options
                    .iter()
                    .find(|opt| opt.id == "thought_level")
                    .and_then(|opt| opt.current_value.as_deref()),
                Some("high")
            );
            let emitted = runtime.shared.emitted_for_test.lock().unwrap().clone();
            assert!(
                emitted.iter().any(|ev| ev["kind"] == "config_options"),
                "expected refreshed config_options event on recovery: {emitted:?}"
            );
            assert!(runtime.shutdown(Duration::from_secs(2)));
        }

        // Case B: `session/new` fallback branch when `session/load` is rejected after kill.
        {
            let dir = tempfile::tempdir().expect("tempdir");
            let ws = dir.path().join("ws");
            std::fs::create_dir_all(&ws).unwrap();
            let authority = spawn_capturing_authority(dir.path());
            let script =
                write_us18_mock_script(dir.path(), "mock-kill-new", "cursor_models_load_fails");
            let runtime = build_runtime(
                dir.path(),
                &ws,
                &authority.endpoint_file,
                "cursor-agent",
                &script,
                false,
            );

            let opened = runtime.open("sess.us18.kill.new");
            assert!(opened.ok, "{opened:?}");
            let exec_id = opened.execution_id.unwrap();

            assert!(runtime.set_option(&exec_id, "model", "gpt-5-pro").ok);
            assert!(runtime.set_option(&exec_id, "thought_level", "high").ok);
            assert!(runtime.prompt(&exec_id, "Initial turn before fallback kill").ok);

            // Simulate kill AND harness switch resetting `rt.meta.model` to default so recovery
            // must read `thread.selected_model` rather than `rt.meta.model`.
            runtime.kill_unresponsive_child_and_mark_recovery();
            {
                let mut rt = runtime.shared.runtime.lock().unwrap();
                rt.meta.model.clear();
            }

            let method_log_path = dir.path().join("mock-kill-new.methods.log");
            std::fs::write(&method_log_path, "").expect("clear log");
            runtime.shared.emitted_for_test.lock().unwrap().clear();

            let after_kill = runtime.prompt(&exec_id, "Follow-up via session/new fallback");
            assert!(after_kill.ok, "session/new fallback prompt failed: {after_kill:?}");

            let log = std::fs::read_to_string(&method_log_path).expect("read log");
            let new_pos = log.find("session/new:").expect("session/new fallback called");
            let model_pos = log
                .find(r#"session/set_config_option:{"configId":"model","sessionId":"cursor_models_load_fails-sess-1","value":"gpt-5-pro"}"#)
                .expect("model reapplied after session/new fallback");
            let thought_pos = log
                .find(r#"session/set_config_option:{"configId":"thought_level","sessionId":"cursor_models_load_fails-sess-1","value":"high"}"#)
                .expect("thought_level reapplied after session/new fallback");
            let prompt_pos = log.find("session/prompt:").expect("prompt sent after fallback");
            assert!(
                new_pos < model_pos && new_pos < thought_pos && model_pos < prompt_pos && thought_pos < prompt_pos,
                "reapply RPCs must execute between session/new and session/prompt: {log}"
            );

            assert_eq!(runtime.model_state().current, "gpt-5-pro");
            let snap = runtime
                .threads()
                .into_iter()
                .find(|t| t.execution_id == exec_id)
                .expect("thread snapshot");
            assert_eq!(
                snap.config_options
                    .iter()
                    .find(|opt| opt.id == "model")
                    .and_then(|opt| opt.current_value.as_deref()),
                Some("gpt-5-pro")
            );
            assert_eq!(
                snap.config_options
                    .iter()
                    .find(|opt| opt.id == "thought_level")
                    .and_then(|opt| opt.current_value.as_deref()),
                Some("high")
            );
            let emitted = runtime.shared.emitted_for_test.lock().unwrap().clone();
            assert!(
                emitted.iter().any(|ev| ev["kind"] == "config_options"),
                "expected refreshed config_options event on session/new fallback: {emitted:?}"
            );
            assert!(runtime.shutdown(Duration::from_secs(2)));
        }
    }
}
