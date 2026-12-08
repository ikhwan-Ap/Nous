// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

#[cfg(test)]
use crate::acp::*;
use crate::acp::tests::fixtures::{attach_echo_pipe, push_test_thread};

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
        let mut rt = runtime.shared.runtime.lock().expect("threads");
        push_message(&mut rt.threads[0].messages, "user", "Explain permissions");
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
    runtime.shared.runtime.lock().expect("meta").meta.cwd = dir.path().to_path_buf();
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
    runtime.shared.runtime.lock().expect("meta").meta.cwd = dir.path().to_path_buf();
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
        let mut rt = runtime.shared.runtime.lock().expect("threads");
        rt.meta.harness = "grok-build".into();
        rt.threads.push(Thread {
            execution_id: "exec-turn".into(),
            prior_execution_id: None,
            pending_continuity_handoff: None,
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
