// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

#[cfg(test)]
use super::fixtures::spawn_wp12_admission_server;
use super::super::harnesses::cursor::{accept_model, read_model_options};
use super::super::harnesses::choose_auth_method;
use super::super::protocol::{relative_location, tool_diff, tool_sha};
use super::super::*;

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
        let mut rt = runtime.shared.runtime.lock().expect("acp threads");
        rt.threads.push(Thread {
            execution_id: "exec-1".into(),
            prior_execution_id: None,
            pending_continuity_handoff: None,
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
            selected_model: None,
            selected_options: BTreeMap::new(),
            turn_index: 0,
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
        let mut rt = runtime.shared.runtime.lock().expect("acp runtime");
        rt.meta.cwd = cwd.to_path_buf();
        rt.threads.push(Thread {
            execution_id: "exec-2".into(),
            prior_execution_id: None,
            pending_continuity_handoff: None,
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
            selected_model: None,
            selected_options: BTreeMap::new(),
            turn_index: 0,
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
    runtime.shared.runtime.lock().expect("acp child").child = Some(child);

    let started = Instant::now();
    let reaped = runtime.shutdown(Duration::from_secs(2));
    assert!(reaped, "shutdown must reap live child within deadline");
    assert!(started.elapsed() <= Duration::from_secs(2));
    assert!(runtime.shared.runtime.lock().expect("acp child").child.is_none());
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
    runtime.shared.runtime.lock().expect("acp threads").threads.push(Thread {
        execution_id: "exec-think".into(),
        prior_execution_id: None,
        pending_continuity_handoff: None,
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
        selected_model: None,
        selected_options: BTreeMap::new(),
        turn_index: 0,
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

#[test]
fn read_bounded_acp_line_enforces_limit_and_bounds_buffer_capacity() {
    const TWO_AND_HALF_MIB: usize = (5 * 1024 * 1024) / 2;

    // Basic LF, CRLF, empty line, and EOF.
    let mut reader = BufReader::new(std::io::Cursor::new(b"{\"a\":1}\n{\"b\":2}\r\n\nlast"));
    let mut buf = Vec::new();
    assert_eq!(
        read_bounded_acp_line(&mut reader, &mut buf, MAX_ACP_STDOUT_LINE_BYTES),
        BoundedLineOutcome::Line
    );
    assert_eq!(buf, b"{\"a\":1}");
    assert_eq!(
        read_bounded_acp_line(&mut reader, &mut buf, MAX_ACP_STDOUT_LINE_BYTES),
        BoundedLineOutcome::Line
    );
    assert_eq!(buf, b"{\"b\":2}");
    assert_eq!(
        read_bounded_acp_line(&mut reader, &mut buf, MAX_ACP_STDOUT_LINE_BYTES),
        BoundedLineOutcome::Line
    );
    assert!(buf.is_empty());
    assert_eq!(
        read_bounded_acp_line(&mut reader, &mut buf, MAX_ACP_STDOUT_LINE_BYTES),
        BoundedLineOutcome::Line
    );
    assert_eq!(buf, b"last");
    assert_eq!(
        read_bounded_acp_line(&mut reader, &mut buf, MAX_ACP_STDOUT_LINE_BYTES),
        BoundedLineOutcome::Eof
    );

    // Exact 2 MiB line followed by newline succeeds and stays bounded.
    let mut exact = vec![b'x'; MAX_ACP_STDOUT_LINE_BYTES];
    exact.push(b'\n');
    let mut exact_reader = BufReader::new(std::io::Cursor::new(exact));
    let mut exact_buf = Vec::new();
    assert_eq!(
        read_bounded_acp_line(&mut exact_reader, &mut exact_buf, MAX_ACP_STDOUT_LINE_BYTES),
        BoundedLineOutcome::Line
    );
    assert_eq!(exact_buf.len(), MAX_ACP_STDOUT_LINE_BYTES);
    assert!(
        exact_buf.capacity() <= TWO_AND_HALF_MIB,
        "capacity {} exceeded 2.5 MiB",
        exact_buf.capacity()
    );

    // 3 MiB newline-free stream with non-power-of-two chunks trips TooLarge without
    // reading all 3 MiB and keeps buffer capacity <= 2.5 MiB (in fact <= 2 MiB).
    struct ChunkedSpamReader {
        remaining: usize,
        read_total: usize,
        chunk_size: usize,
    }
    impl Read for ChunkedSpamReader {
        fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
            if self.remaining == 0 {
                return Ok(0);
            }
            let n = out.len().min(self.chunk_size).min(self.remaining);
            out[..n].fill(b'a');
            self.remaining -= n;
            self.read_total += n;
            Ok(n)
        }
    }
    let spam = ChunkedSpamReader {
        remaining: 3 * 1024 * 1024,
        read_total: 0,
        chunk_size: 7_777,
    };
    let mut spam_reader = BufReader::new(spam);
    let mut spam_buf = Vec::new();
    assert_eq!(
        read_bounded_acp_line(&mut spam_reader, &mut spam_buf, MAX_ACP_STDOUT_LINE_BYTES),
        BoundedLineOutcome::TooLarge
    );
    assert!(
        spam_buf.capacity() <= TWO_AND_HALF_MIB,
        "buffer capacity {} exceeded 2.5 MiB",
        spam_buf.capacity()
    );
    assert!(
        spam_buf.capacity() <= MAX_ACP_STDOUT_LINE_BYTES,
        "buffer capacity {} exceeded 2 MiB cap",
        spam_buf.capacity()
    );
    assert!(
        spam_reader.get_ref().read_total <= TWO_AND_HALF_MIB,
        "reader consumed {} bytes (> 2.5 MiB) instead of stopping on overflow",
        spam_reader.get_ref().read_total
    );
}

#[cfg(unix)]
#[test]
fn bounded_acp_stdout_overflow_sets_reason_reaps_child_and_caps_buffer() {
    use std::os::unix::fs::PermissionsExt;

    const TWO_AND_HALF_MIB: usize = (5 * 1024 * 1024) / 2;

    let dir = tempfile::tempdir().expect("tempdir");
    let ws = dir.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();

    let write_overflow_script = |name: &str, on_prompt_only: bool, pid_file: &Path| -> PathBuf {
        let path = dir.path().join(name);
        let pid_lit = pid_file.to_string_lossy();
        let body = if on_prompt_only {
            format!(
                r#"#!/usr/bin/env node
const fs = require('fs');
const readline = require('readline');
fs.writeFileSync({pid_lit:?}, String(process.pid));
function send(obj) {{ fs.writeSync(1, JSON.stringify(obj) + '\n'); }}
const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
rl.on('line', (line) => {{
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {{
send({{ jsonrpc: '2.0', id: msg.id, result: {{ protocolVersion: 1, authMethods: [] }} }});
  }} else if (msg.method === 'session/new') {{
send({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: 'overflow-sess-1', configOptions: [] }} }});
  }} else if (msg.method === 'session/prompt') {{
try {{
  const chunk = Buffer.alloc(65536, 0x61);
  for (let sent = 0; sent < 3 * 1024 * 1024; sent += chunk.length) {{
    fs.writeSync(1, chunk);
  }}
}} catch (_) {{}}
setInterval(() => {{}}, 1000);
  }}
}});
"#
            )
        } else {
            format!(
                r#"#!/usr/bin/env node
const fs = require('fs');
fs.writeFileSync({pid_lit:?}, String(process.pid));
try {{
  const chunk = Buffer.alloc(65536, 0x61);
  for (let sent = 0; sent < 3 * 1024 * 1024; sent += chunk.length) {{
fs.writeSync(1, chunk);
  }}
}} catch (_) {{}}
setInterval(() => {{}}, 1000);
"#
            )
        };
        std::fs::write(&path, body).unwrap();
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&path, perms).unwrap();
        path
    };

    let assert_pid_reaped = |pid_file: &Path| {
        let pid_str = std::fs::read_to_string(pid_file).expect("child pid file");
        let pid: i32 = pid_str.trim().parse().expect("numeric pid");
        let status = Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("run kill -0");
        assert!(
            !status.success(),
            "overflow child pid {pid} is still alive after reap"
        );
    };

    // Case 1: Immediate 3 MiB newline-free stdout during initialize/ensure().
    let pid_file1 = dir.path().join("overflow-init.pid");
    let init_overflow_bin = write_overflow_script("mock-overflow-init", false, &pid_file1);
    let store1 = SettingsStore::new(dir.path().join("settings-1.json"));
    let mut settings1 = GlobalSettings::default();
    settings1.fallback.auto_fallback_enabled = false;
    settings1.providers.get_mut("agy").unwrap().binary_path =
        init_overflow_bin.to_string_lossy().into_owned();
    store1.save(&settings1).unwrap();
    let rt1 = AcpRuntime::with_stores(
        store1,
        ThreadIndexStore::new(dir.path().join("index-1.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );
    {
        let mut rt = rt1.shared.runtime.lock().unwrap();
        rt.meta.harness = "agy".into();
        rt.meta.cwd = ws.clone();
    }
    rt1.shared
        .signed_in_overrides_for_test
        .lock()
        .unwrap()
        .insert("agy".into(), Some(true));

    let started = Instant::now();
    let err = rt1.ensure().expect_err("3 MiB frame must fail ensure");
    let elapsed = started.elapsed();
    assert_eq!(err, "protocol_frame_too_large");
    assert!(
        elapsed < Duration::from_secs(2),
        "expected reap in < 2s, took {elapsed:?}"
    );
    {
        let rt = rt1.shared.runtime.lock().unwrap();
        assert!(!rt.meta.ready);
        assert_eq!(rt.meta.reason.as_deref(), Some("protocol_frame_too_large"));
    }
    assert!(!rt1.is_child_running(), "overflow child must be reaped");
    assert_pid_reaped(&pid_file1);
    let peak_cap1 = rt1
        .shared
        .max_stdout_buf_cap_for_test
        .load(Ordering::Relaxed);
    assert!(peak_cap1 > 0 && peak_cap1 <= TWO_AND_HALF_MIB, "peak_cap1={peak_cap1}");

    // Case 2: 3 MiB newline-free stdout mid-session during session/prompt.
    let admission = spawn_wp12_admission_server(dir.path());
    let pid_file2 = dir.path().join("overflow-prompt.pid");
    let prompt_overflow_bin = write_overflow_script("mock-overflow-prompt", true, &pid_file2);
    let store2 = SettingsStore::new(dir.path().join("settings-2.json"));
    let mut settings2 = GlobalSettings::default();
    settings2.fallback.auto_fallback_enabled = false;
    settings2.providers.get_mut("agy").unwrap().binary_path =
        prompt_overflow_bin.to_string_lossy().into_owned();
    store2.save(&settings2).unwrap();
    let rt2 = AcpRuntime::with_stores(
        store2,
        ThreadIndexStore::new(dir.path().join("index-2.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );
    {
        let mut rt = rt2.shared.runtime.lock().unwrap();
        rt.meta.harness = "agy".into();
        rt.meta.cwd = ws;
    }
    *rt2.shared.admission_endpoint_for_test.lock().unwrap() =
        Some(admission.endpoint_file.clone());
    rt2.shared
        .signed_in_overrides_for_test
        .lock()
        .unwrap()
        .insert("agy".into(), Some(true));

    let opened = rt2.open("sess.overflow.prompt");
    assert!(opened.ok, "{opened:?}");
    let eid = opened.execution_id.unwrap();
    let started = Instant::now();
    let reply = rt2.prompt(&eid, "trigger 3 MiB stdout");
    let elapsed = started.elapsed();
    assert!(!reply.ok);
    assert_eq!(reply.reason.as_deref(), Some("protocol_frame_too_large"));
    assert!(
        elapsed < Duration::from_secs(2),
        "expected reap in < 2s, took {elapsed:?}"
    );
    {
        let rt = rt2.shared.runtime.lock().unwrap();
        assert!(!rt.meta.ready);
        assert_eq!(rt.meta.reason.as_deref(), Some("protocol_frame_too_large"));
    }
    assert!(!rt2.is_child_running(), "overflow child must be reaped");
    assert_pid_reaped(&pid_file2);
    let peak_cap2 = rt2
        .shared
        .max_stdout_buf_cap_for_test
        .load(Ordering::Relaxed);
    assert!(peak_cap2 > 0 && peak_cap2 <= TWO_AND_HALF_MIB, "peak_cap2={peak_cap2}");
}

#[test]
fn tauri_conf_enables_freeze_prototype() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json");
    let raw = std::fs::read_to_string(&path).expect("read tauri.conf.json");
    let parsed: Value = serde_json::from_str(&raw).expect("parse tauri.conf.json");
    assert_eq!(
        parsed.pointer("/app/security/freezePrototype"),
        Some(&json!(true)),
        "tauri.conf.json must set app.security.freezePrototype = true"
    );
}
