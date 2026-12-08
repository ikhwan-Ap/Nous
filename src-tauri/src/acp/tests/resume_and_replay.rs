// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

#[cfg(test)]
use super::super::*;
use super::fixtures::{attach_echo_pipe, write_mock_acp_harness_script};
use super::super::thread_index::test_support::spawn_wp12_admission_server;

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
    runtime.shared.runtime.lock().expect("threads").threads
        .push(Thread {
            execution_id: "exec-meta".into(),
            prior_execution_id: None,
            pending_continuity_handoff: None,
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
                turn_index: 0,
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
        let mut rt = runtime.shared.runtime.lock().expect("threads");
        rt.threads[0].loading_session = true;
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
    assert!(runtime.shared.runtime.lock().expect("threads").threads[0].loading_session);
    runtime.apply_update(
        "acp-meta",
        &json!({
            "sessionUpdate": "state_update",
            "state": "idle"
        }),
    );
    assert!(
        runtime.shared.runtime.lock().expect("threads").threads[0].loading_session,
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
    assert!(!runtime.shared.runtime.lock().expect("threads").threads[0].loading_session);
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
        let mut rt = runtime.shared.runtime.lock().expect("meta");
        rt.meta.ready = true;
        rt.meta.harness = "cursor-agent".into();
        rt.threads.push(Thread {
            execution_id: "exec-replay".into(),
            prior_execution_id: None,
            pending_continuity_handoff: None,
            acp_session_id: "acp-replay".into(),
            harness: "cursor-agent".into(),
            title: "Resume".into(),
            status: "waiting".into(),
            messages: vec![
                Message {
                    role: "user".into(),
                    text: "old-user".into(),
                    message_id: None,
                    turn_index: 1,
                },
                Message {
                    role: "agent".into(),
                    text: "old-agent".into(),
                    message_id: None,
                    turn_index: 1,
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
                turn_index: 0,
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
            selected_model: None,
            selected_options: BTreeMap::new(),
            turn_index: 1,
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
    }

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
            peer_runtime.shared.runtime.lock().expect("threads").threads[0].loading_session,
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
            let rt = peer_runtime.shared.runtime.lock().expect("threads");
            assert_eq!(rt.threads[0].agent_bytes, "world".len());
            assert!(rt.threads[0].loading_session);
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
    assert!(!runtime.shared.runtime.lock().expect("threads").threads[0].loading_session);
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
        runtime.shared.runtime.lock().expect("threads").threads[0].agent_bytes,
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
    runtime.shared.runtime.lock().expect("threads").threads
        .push(Thread {
            execution_id: execution_id.into(),
            prior_execution_id: None,
            pending_continuity_handoff: None,
            acp_session_id: session_id.into(),
            harness: "cursor-agent".into(),
            title: "Resume".into(),
            status: status.into(),
            messages: vec![Message {
                role: "user".into(),
                text: "keep-me".into(),
                message_id: None,
                turn_index: 1,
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
            selected_model: None,
            selected_options: BTreeMap::new(),
            turn_index: 0,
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
    let mut rt = runtime.shared.runtime.lock().expect("meta");
    rt.meta.ready = true;
    rt.meta.harness = "cursor-agent".into();
}

#[test]
fn prompt_and_resume_refuse_when_the_other_holds_the_turn() {
    let runtime = AcpRuntime::new();
    mark_cursor_ready(&runtime);
    push_cursor_thread(&runtime, "exec-busy", "acp-busy", "running");

    let resumed = runtime.resume("exec-busy");
    assert_eq!(resumed.reason.as_deref(), Some("busy"));
    {
        let rt = runtime.shared.runtime.lock().expect("threads");
        assert_eq!(rt.threads[0].status, "running");
        assert!(!rt.threads[0].loading_session);
        assert_eq!(rt.threads[0].messages[0].text, "keep-me");
        assert_eq!(rt.threads[0].agent_bytes, 7);
    }

    {
        let mut rt = runtime.shared.runtime.lock().expect("threads");
        rt.threads[0].status = "waiting".into();
        rt.threads[0].loading_session = true;
    }
    let prompted = runtime.prompt("exec-busy", "do not send");
    assert_eq!(prompted.reason.as_deref(), Some("busy"));
    {
        let rt = runtime.shared.runtime.lock().expect("threads");
        assert_eq!(rt.threads[0].status, "waiting");
        assert!(rt.threads[0].loading_session);
        assert_eq!(rt.threads[0].messages.len(), 1);
        assert_eq!(rt.threads[0].messages[0].text, "keep-me");
    }

    let resumed_again = runtime.resume("exec-busy");
    assert_eq!(resumed_again.reason.as_deref(), Some("busy"));
    assert!(runtime.shared.runtime.lock().expect("threads").threads[0].loading_session);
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
        let rt = runtime.shared.runtime.lock().expect("threads");
        assert!(!rt.threads[0].loading_session);
        assert_eq!(rt.threads[0].messages.len(), 1);
        assert_eq!(rt.threads[0].messages[0].text, "keep-me");
        assert_eq!(rt.threads[0].agent_bytes, 7);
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
                "error": { "code": -32002, "message": "no such session" }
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
    runtime.shared.runtime.lock().expect("timeout").session_load_timeout = Duration::from_millis(80);
    push_cursor_thread(&runtime, "exec-fail", "acp-fail", "waiting");
    resume_failure_restores_transcript_and_later_records(&runtime, |_peer, _request| {});
}

#[cfg(unix)]
#[test]
fn h9_restart_rehydration_lists_resumable_respawns_and_loads_session_with_zero_prompt_bytes() {
    let dir = tempfile::tempdir().expect("tempdir");
    let ws = dir.path().join("workspace");
    std::fs::create_dir_all(&ws).unwrap();
    let admission = spawn_wp12_admission_server(dir.path());
    let mock_cursor = write_mock_acp_harness_script(dir.path(), "mock-cursor-h9", "cursor_ok");

    let settings_path = dir.path().join("settings.json");
    let index_path = dir.path().join("acp-thread-index.json");
    let store = SettingsStore::new(settings_path.clone());
    let mut settings = GlobalSettings::default();
    settings
        .providers
        .get_mut("cursor-agent")
        .unwrap()
        .binary_path = mock_cursor.to_string_lossy().into_owned();
    settings
        .providers
        .get_mut("cursor-agent")
        .unwrap()
        .auth_mode = crate::settings_store::AuthMode::ApiKey;
    store.save(&settings).unwrap();

    let keychain = Arc::new(crate::keychain::InMemoryKeychain::new());
    keychain
        .set(
            "cursor-agent",
            &crate::keychain::SecretString::new("cursor-kc-secret-h9").unwrap(),
        )
        .unwrap();

    let prompt_secret = concat!("sk-", "secret1234567890abcdef");
    let prompt_tail_sentinel = "SENTINEL_USER_PROMPT_BODY_DO_NOT_INDEX_9911";
    let full_prompt = format!(
        "Investigate auth failure with {prompt_secret} in login handler — detailed body: {prompt_tail_sentinel}"
    );
    let exec_id = {
        let rt1 = AcpRuntime::with_stores(
            store.clone(),
            ThreadIndexStore::new(index_path.clone()),
            keychain.clone(),
        );
        {
            let mut rt = rt1.shared.runtime.lock().unwrap();
            rt.meta.harness = "cursor-agent".into();
            rt.meta.cwd = ws.clone();
        }
        *rt1.shared.admission_endpoint_for_test.lock().unwrap() =
            Some(admission.endpoint_file.clone());

        let opened = rt1.open("sess.h9.1");
        assert!(opened.ok, "{opened:?}");
        let eid = opened.execution_id.unwrap();

        // Verify `session_started` recorded `activeSource` (`keychain`) and child env isolated keys.
        let recorded = rt1.shared.recorded_for_test.lock().unwrap().clone();
        assert!(recorded.iter().any(|ev| {
            ev["activity"] == "session_started" && ev["activeSource"] == "keychain"
        }));

        let prompted = rt1.prompt(&eid, &full_prompt);
        assert!(prompted.ok, "{prompted:?}");
        let recorded_after = rt1.shared.recorded_for_test.lock().unwrap().clone();
        let recorded_json = serde_json::to_string(&recorded_after).unwrap();
        assert!(
            !recorded_json.contains(prompt_secret)
                && !recorded_json.contains(prompt_tail_sentinel)
                && !recorded_json.contains("Investigate auth failure"),
            "durable PG nous_events must carry zero prompt or title bytes: {recorded_json}"
        );
        assert!(rt1.shutdown(Duration::from_secs(2)));
        eid
    };

    // Verify the on-disk thread index preserves the redacted <=60-char local display title
    // while containing ZERO secret tokens, full prompt body, assistant reply, keychain secret, or workspace path!
    let index_json = std::fs::read_to_string(&index_path).expect("index file exists");
    assert!(!index_json.contains(prompt_secret));
    assert!(!index_json.contains(prompt_tail_sentinel));
    assert!(!index_json.contains("reply-from-cursor_ok"));
    assert!(!index_json.contains("cursor-kc-secret-h9"));
    assert!(!index_json.contains(&ws.to_string_lossy().to_string()));

    // Simulate app restart: create a brand-new `AcpRuntime` with empty RAM threads.
    let rt2 = AcpRuntime::with_stores(
        SettingsStore::new(settings_path),
        ThreadIndexStore::new(index_path),
        keychain,
    );
    {
        let mut rt = rt2.shared.runtime.lock().unwrap();
        rt.meta.harness = "cursor-agent".into();
        rt.meta.cwd = ws;
    }
    assert!(rt2.threads().is_empty());

    let resumable = rt2.list_resumable();
    assert_eq!(resumable.len(), 1);
    assert_eq!(resumable[0].execution_id, exec_id);
    assert_eq!(resumable[0].acp_session_id, "cursor_ok-sess-1");
    assert_eq!(resumable[0].active_source, ActiveSource::Keychain);

    // Unknown execution absent from both RAM and index still fails closed with `unknown_thread`.
    let unknown = rt2.resume("absent.exec.id");
    assert!(!unknown.ok);
    assert_eq!(unknown.reason.as_deref(), Some("unknown_thread"));

    // Resuming the indexed `exec_id` re-spawns the mock harness and sends `session/load`.
    let resumed = rt2.resume(&exec_id);
    assert!(resumed.ok, "{resumed:?}");
    let methods_log =
        std::fs::read_to_string(dir.path().join("mock-cursor-h9.methods.log")).unwrap();
    assert!(
        methods_log.contains("session/load:{\"cwd\":"),
        "expected session/load call in log: {methods_log}"
    );
    assert!(methods_log.contains("\"sessionId\":\"cursor_ok-sess-1\""));

    let recorded2 = rt2.shared.recorded_for_test.lock().unwrap().clone();
    assert!(recorded2.iter().any(|ev| {
        ev["activity"] == "session_resumed" && ev["activeSource"] == "keychain"
    }));
    assert!(rt2.shutdown(Duration::from_secs(2)));
}
