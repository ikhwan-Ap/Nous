// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

#[cfg(test)]
use super::super::*;
use super::fixtures::{
    attach_echo_pipe, spawn_wp12_admission_server, write_mock_acp_harness_script,
};
use super::super::integrations::HarnessDriver;

#[test]
fn drop_in_option_and_context_commands_are_auto_registered_by_build_script() {
    for cmd in ["acp_set_option", "acp_context_status"] {
        assert!(
            commands::is_registered(cmd),
            "{cmd} must be registered in commands_gen"
        );
    }
}

#[test]
fn parse_session_config_options_preserves_bracketed_slugs_and_synthesizes_mode() {
    let cursor_created = json!({
        "sessionId": "acp-cur-1",
        "modes": {
            "currentModeId": "agent",
            "availableModes": [
                { "id": "agent", "name": "Agent" },
                { "id": "plan", "name": "Plan" }
            ]
        },
        "configOptions": [{
            "id": "model",
            "name": "Model",
            "category": "model",
            "type": "select",
            "currentValue": "default[]",
            "options": [
                { "value": "default[]", "name": "Auto" },
                { "value": "composer-2.5[fast=true]", "name": "composer-2.5" }
            ]
        }]
    });
    let options = parse_session_config_options(&cursor_created);
    assert_eq!(options.len(), 2);
    let model = options.iter().find(|o| o.id == "model").expect("model opt");
    assert_eq!(model.current_value.as_deref(), Some("default[]"));
    assert!(model
        .options
        .iter()
        .any(|c| c.id == "composer-2.5[fast=true]"));
    let mode = options.iter().find(|o| o.id == "mode").expect("mode opt");
    assert_eq!(mode.current_value.as_deref(), Some("agent"));
    assert_eq!(mode.options.len(), 2);

    assert!(config_option_value_ok("composer-2.5[fast=true]"));
    assert!(config_option_value_ok(
        "grok-4.7[context=256k,reasoning_effort=high,fast=true]"
    ));
    assert!(!config_option_value_ok(""));
    assert!(!config_option_value_ok("has space"));
    assert!(!config_option_value_ok("--always-approve"));
    assert!(!config_option_value_ok("line1\nline2"));
    assert!(!config_option_value_ok(&"a".repeat(121)));
}

#[cfg(unix)]
#[test]
fn set_option_validates_dispatches_mode_and_config_option_and_handles_updates() {
    let runtime = AcpRuntime::new();
    let seeded_options = vec![
        ConfigOptionDto {
            id: "model".into(),
            label: "Model".into(),
            category: "model".into(),
            kind: "select".into(),
            current_value: Some("default[]".into()),
            options: vec![
                ConfigOptionChoiceDto {
                    id: "default[]".into(),
                    label: "Auto".into(),
                    description: None,
                },
                ConfigOptionChoiceDto {
                    id: "composer-2.5[fast=true]".into(),
                    label: "composer-2.5".into(),
                    description: None,
                },
            ],
        },
        ConfigOptionDto {
            id: "mode".into(),
            label: "Mode".into(),
            category: "mode".into(),
            kind: "select".into(),
            current_value: Some("agent".into()),
            options: vec![
                ConfigOptionChoiceDto {
                    id: "agent".into(),
                    label: "Agent".into(),
                    description: None,
                },
                ConfigOptionChoiceDto {
                    id: "plan".into(),
                    label: "Plan".into(),
                    description: None,
                },
            ],
        },
    ];
    runtime.shared.runtime.lock().expect("threads").threads.push(Thread {
        execution_id: "exec-opt".into(),
        prior_execution_id: None,
        pending_continuity_handoff: None,
        acp_session_id: "acp-opt".into(),
        harness: "cursor-agent".into(),
        title: "Option test".into(),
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
        config_options: seeded_options,
        selected_model: None,
        selected_options: BTreeMap::new(),
        turn_index: 0,
        uses_modes: true,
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

    // Closed refusal tokens before RPC dispatch.
    assert_eq!(
        runtime
            .set_option("exec-opt", "model", "--dangerously-skip")
            .reason
            .as_deref(),
        Some("invalid_input")
    );
    assert_eq!(
        runtime
            .set_option("exec-opt", "model", "bad value")
            .reason
            .as_deref(),
        Some("invalid_input")
    );
    assert_eq!(
        runtime
            .set_option("no-such-thread", "model", "composer-2.5[fast=true]")
            .reason
            .as_deref(),
        Some("unknown_thread")
    );
    assert_eq!(
        runtime
            .set_option("exec-opt", "model", "unadvertised-model")
            .reason
            .as_deref(),
        Some("model_rejected")
    );
    assert_eq!(
        runtime
            .set_option("exec-opt", "unknown_opt", "x")
            .reason
            .as_deref(),
        Some("model_rejected")
    );

    let reader = attach_echo_pipe(&runtime);
    let captured = Arc::new(Mutex::new(Vec::<Value>::new()));
    let captured_clone = Arc::clone(&captured);
    let rt_for_peer = Arc::clone(&runtime);
    std::thread::spawn(move || {
        let mut reader = reader;
        loop {
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let Ok(req) = serde_json::from_str::<Value>(&line) else {
                        continue;
                    };
                    captured_clone.lock().expect("captured").push(req.clone());
                    let id = req.get("id").cloned().unwrap_or(json!(1));
                    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
                    let result = match method {
                        "session/set_config_option" => json!({ "configOptions": [] }),
                        "session/set_mode" => json!({}),
                        _ => json!({}),
                    };
                    rt_for_peer.on_line(
                        &json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string(),
                    );
                }
            }
        }
    });

    let model_reply = runtime.set_option("exec-opt", "model", "composer-2.5[fast=true]");
    assert!(model_reply.ok, "set_option model failed: {model_reply:?}");
    let mode_reply = runtime.set_option("exec-opt", "mode", "plan");
    assert!(mode_reply.ok, "set_option mode failed: {mode_reply:?}");

    let snap = &runtime.threads()[0];
    assert_eq!(
        snap.config_options
            .iter()
            .find(|o| o.id == "model")
            .and_then(|o| o.current_value.as_deref()),
        Some("composer-2.5[fast=true]")
    );
    assert_eq!(
        snap.config_options
            .iter()
            .find(|o| o.id == "mode")
            .and_then(|o| o.current_value.as_deref()),
        Some("plan")
    );

    // Server-initiated config_option_update updates state & emits config_options.
    runtime.on_line(
        &json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "acp-opt",
                "update": {
                    "sessionUpdate": "config_option_update",
                    "configId": "model",
                    "currentValue": "default[]"
                }
            }
        })
        .to_string(),
    );
    assert_eq!(
        runtime.threads()[0]
            .config_options
            .iter()
            .find(|o| o.id == "model")
            .and_then(|o| o.current_value.as_deref()),
        Some("default[]")
    );

    let rpcs = captured.lock().expect("captured").clone();
    assert_eq!(rpcs.len(), 2);
    assert_eq!(rpcs[0]["method"], "session/set_config_option");
    assert_eq!(rpcs[0]["params"]["configId"], "model");
    assert_eq!(rpcs[0]["params"]["value"], "composer-2.5[fast=true]");
    assert_eq!(rpcs[1]["method"], "session/set_mode");
    assert_eq!(rpcs[1]["params"]["modeId"], "plan");

    let emitted = runtime
        .shared
        .emitted_for_test
        .lock()
        .expect("emitted")
        .clone();
    let cfg_emits: Vec<&Value> = emitted
        .iter()
        .filter(|e| e["kind"] == "config_options" && e["executionId"] == "exec-opt")
        .collect();
    assert_eq!(cfg_emits.len(), 3);
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn first_prompt_attaches_k5_context_only_once_keeps_thread_messages_clean_and_fails_closed() {
    use super::super::context_bridge::test_support::spawn_mock_start_context_endpoint;

    let ok_body = json!({
        "contractVersion": "nous_local_host/v1",
        "status": "admitted",
        "intent": {
            "schemaVersion": "2",
            "projectId": "nous",
            "sessionId": "acp.sess.k5",
            "executionId": "exec.k5.ok",
            "taskId": "task.k5.1",
            "hostCapsuleDigest": "a".repeat(64),
            "taskContext": {
                "contractVersion": "context_mandatory_task_projection/v1",
                "watermark": "55",
                "compiled": {
                    "contractVersion": "context_task/v1",
                    "purpose": "task",
                    "projectId": "nous",
                    "taskId": "task.k5.1",
                    "capsuleId": "desktop.capsule.k5",
                    "capsuleGeneration": 1,
                    "capsuleDigest": "d".repeat(64),
                    "dependencyDigest": "b".repeat(64),
                    "records": [{
                        "projectId": "nous",
                        "recordId": "task.k5.1",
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
    .to_string();
    let mock_ok = spawn_mock_start_context_endpoint("tok-mod", ok_body, Duration::ZERO);

    let runtime = AcpRuntime::new();
    runtime.shared.runtime.lock().expect("meta").meta.session_token = "acp.sess.k5".into();
    *runtime
        .shared
        .admission_endpoint_for_test
        .lock()
        .expect("endpoint") = Some(mock_ok.endpoint_path.clone());
    runtime.shared.runtime.lock().expect("threads").threads.push(Thread {
        execution_id: "exec.k5.ok".into(),
        prior_execution_id: None,
        pending_continuity_handoff: None,
        acp_session_id: "acp.k5.ok".into(),
        harness: "cursor-agent".into(),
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

    let reader = attach_echo_pipe(&runtime);
    let sent_prompts = Arc::new(Mutex::new(Vec::<Vec<Value>>::new()));
    let sent_clone = Arc::clone(&sent_prompts);
    let rt_for_peer = Arc::clone(&runtime);
    std::thread::spawn(move || {
        let mut reader = reader;
        loop {
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let Ok(req) = serde_json::from_str::<Value>(&line) else {
                        continue;
                    };
                    if req.get("method").and_then(Value::as_str) == Some("session/prompt") {
                        let blocks = req
                            .pointer("/params/prompt")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default();
                        sent_clone.lock().expect("sent").push(blocks);
                        // Simulate a harness echoing the K5 context prefix back via user_message_chunk,
                        // then answering the prompt normally.
                        rt_for_peer.on_line(
                            &json!({
                                "jsonrpc": "2.0",
                                "method": "session/update",
                                "params": {
                                    "sessionId": "acp.k5.ok",
                                    "update": {
                                        "sessionUpdate": "user_message_chunk",
                                        "content": {
                                            "type": "text",
                                            "text": "[Nous K5 Task Context v1]\nechoed block\n[/Nous K5 Task Context]"
                                        }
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
                                    "sessionId": "acp.k5.ok",
                                    "update": {
                                        "sessionUpdate": "agent_message_chunk",
                                        "content": { "type": "text", "text": "Ack." }
                                    }
                                }
                            })
                            .to_string(),
                        );
                        let id = req.get("id").cloned().unwrap_or(json!(1));
                        rt_for_peer.on_line(
                            &json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": { "stopReason": "end_turn" }
                            })
                            .to_string(),
                        );
                    }
                }
            }
        }
    });

    // First prompt: fetches K5 once, prepends K5 block, emits context_status(k5Attached: true).
    let r1 = runtime.prompt("exec.k5.ok", "First question");
    assert!(r1.ok, "first prompt failed: {r1:?}");
    // Second prompt on the same thread: skips K5 pickup and sends only user text.
    let r2 = runtime.prompt("exec.k5.ok", "Follow-up question");
    assert!(r2.ok, "second prompt failed: {r2:?}");

    assert_eq!(
        mock_ok.requests.load(std::sync::atomic::Ordering::Relaxed),
        1,
        "start-context must be fetched only once on first prompt"
    );
    assert_eq!(
        mock_ok.seen_paths.lock().expect("seen_paths").as_slice(),
        &["GET /api/host-control/start-context?executionId=exec.k5.ok HTTP/1.1"]
    );
    let prompts = sent_prompts.lock().expect("sent").clone();
    assert_eq!(prompts.len(), 2);
    assert_eq!(prompts[0].len(), 2);
    assert!(prompts[0][0]["text"]
        .as_str()
        .unwrap_or("")
        .starts_with("[Nous K5 Task Context v1]"));
    assert_eq!(prompts[0][1]["text"], "First question");
    assert_eq!(prompts[1].len(), 1);
    assert_eq!(prompts[1][0]["text"], "Follow-up question");

    let status = runtime.context_status(Some("exec.k5.ok"));
    assert!(status.k5_attached);
    assert_eq!(status.capsule_id.as_deref(), Some("desktop.capsule.k5"));

    // Neither stored thread.messages nor emitted message events expose K5 context text.
    let snap = runtime
        .threads()
        .into_iter()
        .find(|t| t.execution_id == "exec.k5.ok")
        .expect("ok thread");
    assert_eq!(snap.messages.len(), 4);
    assert_eq!(snap.messages[0].text, "First question");
    assert_eq!(snap.messages[2].text, "Follow-up question");
    assert!(snap
        .messages
        .iter()
        .all(|m| !m.text.contains("[Nous K5 Task Context v1]")));
    let emitted = runtime
        .shared
        .emitted_for_test
        .lock()
        .expect("emitted")
        .clone();
    assert!(emitted.iter().any(|e| {
        e["executionId"] == "exec.k5.ok"
            && e["kind"] == "context_status"
            && e["k5Attached"] == true
            && e["capsuleId"] == "desktop.capsule.k5"
    }));
    assert!(emitted
        .iter()
        .filter(|e| e["kind"] == "message")
        .all(|e| !e["text"]
            .as_str()
            .unwrap_or("")
            .contains("[Nous K5 Task Context v1]")));

    // Refused/unavailable start-context fails closed cleanly without blocking prompt delivery.
    let refused_body = json!({
        "contractVersion": "nous_local_host/v1",
        "status": "refused",
        "reason": "context_incomplete"
    })
    .to_string();
    let mock_ref = spawn_mock_start_context_endpoint("tok-ref", refused_body, Duration::ZERO);
    *runtime
        .shared
        .admission_endpoint_for_test
        .lock()
        .expect("endpoint") = Some(mock_ref.endpoint_path.clone());
    runtime.shared.runtime.lock().expect("threads").threads.push(Thread {
        execution_id: "exec.k5.ref".into(),
        prior_execution_id: None,
        pending_continuity_handoff: None,
        acp_session_id: "acp.k5.ok".into(),
        harness: "cursor-agent".into(),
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
    let r_ref = runtime.prompt("exec.k5.ref", "Run without K5");
    assert!(r_ref.ok, "prompt must proceed fail-closed on refused K5");
    let ref_status = runtime.context_status(Some("exec.k5.ref"));
    assert!(!ref_status.k5_attached);
    assert!(ref_status.capsule_id.is_none());
    let prompts_after_ref = sent_prompts.lock().expect("sent").clone();
    assert_eq!(prompts_after_ref.len(), 3);
    assert_eq!(prompts_after_ref[2].len(), 1);
    assert_eq!(prompts_after_ref[2][0]["text"], "Run without K5");

    assert!(runtime.shutdown(Duration::from_secs(2)));
}

struct MockAgyH6Driver;

impl HarnessDriver for MockAgyH6Driver {
    fn kind(&self) -> &'static str {
        "agy"
    }
    fn label(&self) -> &'static str {
        "Antigravity"
    }
    fn binary_names(&self) -> &'static [&'static str] {
        &["agy"]
    }
    fn spawn_args(&self) -> &'static [&'static str] {
        &["acp"]
    }
    fn choose_auth(&self, _methods: &[String], _has_api_key: bool) -> AuthChoice {
        AuthChoice::Skip
    }
    fn auth_hint(&self) -> &'static str {
        "agy acp --login"
    }
    fn api_key_env(&self) -> Option<&'static str> {
        Some("GEMINI_API_KEY")
    }
    fn normalize_config_options(
        &self,
        raw: &[ConfigOptionDto],
        policy: &HarnessPolicy,
    ) -> Vec<ConfigOptionDto> {
        provider_env::apply_agy_third_party_model_policy(raw, policy)
    }
    fn accept_model(&self, id: &str) -> bool {
        // Accepts slash/colon slugs that `integrations::cursor::accept_model` rejects!
        id.is_empty()
            || id == "default"
            || id == "gemini/2.5-pro:thinking"
            || id == "claude-sonnet-4"
    }
}

#[cfg(unix)]
#[test]
fn h6_driver_hooks_preserve_third_party_agy_badge_hide_policy_and_route_set_model() {
    let dir = tempfile::tempdir().expect("tempdir");
    let store = SettingsStore::new(dir.path().join("settings.json"));
    let index = ThreadIndexStore::new(dir.path().join("acp-thread-index.json"));
    let keychain = Arc::new(crate::keychain::InMemoryKeychain::new());
    let runtime = AcpRuntime::with_stores(store, index, keychain);

    runtime
        .shared
        .driver_overrides_for_test
        .lock()
        .unwrap()
        .insert("agy".into(), Arc::new(MockAgyH6Driver));

    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.meta.ready = true;
        rt.meta.harness = "agy".into();
        rt.threads.push(Thread {
        execution_id: "exec-h6".into(),
        prior_execution_id: None,
        pending_continuity_handoff: None,
        acp_session_id: "sess-h6".into(),
        harness: "agy".into(),
        title: "H6 test".into(),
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
        config_options: vec![ConfigOptionDto {
            id: "model".into(),
            label: "Model".into(),
            category: "model".into(),
            kind: "select".into(),
            current_value: Some("gemini/2.5-pro:thinking".into()),
            options: vec![
                ConfigOptionChoiceDto {
                    id: "gemini/2.5-pro:thinking".into(),
                    label: "Gemini 2.5 Pro".into(),
                    description: None,
                },
                ConfigOptionChoiceDto {
                    id: "claude-sonnet-4".into(),
                    label: "Claude Sonnet 4".into(),
                    description: None,
                },
            ],
        }],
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

    // 1. `set_model` on a non-Cursor (`agy`) thread uses `MockAgyH6Driver::accept_model`,
    // accepting `gemini/2.5-pro:thinking` (which `integrations::cursor::accept_model` rejects!).
    assert!(!integrations::cursor::accept_model(
        "gemini/2.5-pro:thinking",
        &[]
    ));
    let mut reader = attach_echo_pipe(&runtime);
    let peer_rt = Arc::clone(&runtime);
    let peer = std::thread::spawn(move || {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        let req: Value = serde_json::from_str(&line).unwrap();
        peer_rt.on_line(
            &json!({ "jsonrpc": "2.0", "id": req["id"], "result": {} }).to_string(),
        );
        reader
    });
    let model_reply = runtime.set_model("gemini/2.5-pro:thinking");
    let mut reader = peer.join().unwrap();
    assert!(model_reply.ok, "{model_reply:?}");

    // 2. `acp_set_option` response preserves `"third-party via agy"` badge (`OQ-2` default hide=false).
    let peer_rt2 = Arc::clone(&runtime);
    let peer2 = std::thread::spawn(move || {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        let req: Value = serde_json::from_str(&line).unwrap();
        peer_rt2.on_line(
            &json!({
                "jsonrpc": "2.0",
                "id": req["id"],
                "result": {
                    "configOptions": [{
                        "id": "model",
                        "name": "Model",
                        "category": "model",
                        "type": "select",
                        "currentValue": "claude-sonnet-4",
                        "options": [
                            { "value": "gemini/2.5-pro:thinking", "name": "Gemini 2.5 Pro" },
                            { "value": "claude-sonnet-4", "name": "Claude Sonnet 4" }
                        ]
                    }]
                }
            })
            .to_string(),
        );
    });
    let set_opt = runtime.set_option("exec-h6", "model", "claude-sonnet-4");
    peer2.join().unwrap();
    assert!(set_opt.ok, "{set_opt:?}");
    let snap1 = &runtime.threads()[0];
    let claude_choice = snap1.config_options[0]
        .options
        .iter()
        .find(|c| c.id == "claude-sonnet-4")
        .expect("claude choice visible when hideThirdPartyAgyModels=false");
    assert_eq!(
        claude_choice.description.as_deref(),
        Some("third-party via agy")
    );

    // 3. `config_option_update` notification also preserves `"third-party via agy"` badge,
    // and hides `claude-*` when `hideThirdPartyAgyModels = true`.
    runtime.apply_update(
        "sess-h6",
        &json!({
            "sessionUpdate": "config_option_update",
            "configOptions": [{
                "id": "model",
                "name": "Model",
                "category": "model",
                "type": "select",
                "currentValue": "gemini/2.5-pro:thinking",
                "options": [
                    { "value": "gemini/2.5-pro:thinking", "name": "Gemini 2.5 Pro" },
                    { "value": "claude-sonnet-4", "name": "Claude Sonnet 4" }
                ]
            }]
        }),
    );
    let snap2 = &runtime.threads()[0];
    assert_eq!(
        snap2.config_options[0]
            .options
            .iter()
            .find(|c| c.id == "claude-sonnet-4")
            .and_then(|c| c.description.as_deref()),
        Some("third-party via agy")
    );

    // Toggle `hideThirdPartyAgyModels = true` and verify `config_option_update` filters `claude-*` out.
    crate::acp::commands::settings::settings_update_impl(
        &runtime,
        crate::settings_store::SettingsUpdateInput {
            hide_third_party_agy_models: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    runtime.apply_update(
        "sess-h6",
        &json!({
            "sessionUpdate": "config_option_update",
            "configOptions": [{
                "id": "model",
                "name": "Model",
                "category": "model",
                "type": "select",
                "currentValue": "claude-sonnet-4",
                "options": [
                    { "value": "gemini/2.5-pro:thinking", "name": "Gemini 2.5 Pro" },
                    { "value": "claude-sonnet-4", "name": "Claude Sonnet 4" }
                ]
            }]
        }),
    );
    let snap3 = &runtime.threads()[0];
    assert!(snap3.config_options[0]
        .options
        .iter()
        .all(|c| !c.id.starts_with("claude-")));
    assert_eq!(
        snap3.config_options[0].current_value.as_deref(),
        Some("gemini/2.5-pro:thinking")
    );
    let _ = runtime.shutdown(Duration::from_secs(1));
}

#[cfg(unix)]
#[test]
fn real_agy_driver_enforces_oq2_never_default_and_preserves_badge_across_set_option_and_updates() {
    let dir = tempfile::tempdir().expect("tempdir");
    let ws = dir.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let admission = spawn_wp12_admission_server(dir.path());
    let mock_agy_claude_only =
        write_mock_acp_harness_script(dir.path(), "mock-agy-claude-only", "agy_claude_only");
    let mock_agy_ok = write_mock_acp_harness_script(dir.path(), "mock-agy-oq2", "agy_ok");

    // Case 1: claude-only mock fails closed with `no_default_model` and never calls set_config_option.
    let store1 = SettingsStore::new(dir.path().join("settings-only.json"));
    let mut s1 = GlobalSettings::default();
    s1.providers.get_mut("agy").unwrap().binary_path =
        mock_agy_claude_only.to_string_lossy().into_owned();
    store1.save(&s1).unwrap();
    let rt1 = AcpRuntime::with_stores(
        store1,
        ThreadIndexStore::new(dir.path().join("idx-only.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );
    {
        let mut rt = rt1.shared.runtime.lock().unwrap();
        rt.meta.harness = "agy".into();
        rt.meta.cwd = ws.clone();
    }
    *rt1.shared.admission_endpoint_for_test.lock().unwrap() =
        Some(admission.endpoint_file.clone());
    let fail_open = rt1.open("sess.agy.only");
    assert!(!fail_open.ok);
    assert_eq!(fail_open.reason.as_deref(), Some("no_default_model"));
    let only_methods =
        std::fs::read_to_string(dir.path().join("mock-agy-claude-only.methods.log")).unwrap();
    assert!(!only_methods.contains("session/set_config_option"));
    assert!(rt1.shutdown(Duration::from_secs(2)));

    // Case 2: normal mock `agy` preserves `"third-party via agy"` badge on open, set_option,
    // and config_option_update, and allows explicit operator pick of `claude-sonnet-4`.
    let store2 = SettingsStore::new(dir.path().join("settings-ok.json"));
    let mut s2 = GlobalSettings::default();
    s2.providers.get_mut("agy").unwrap().binary_path =
        mock_agy_ok.to_string_lossy().into_owned();
    store2.save(&s2).unwrap();
    let rt2 = AcpRuntime::with_stores(
        store2,
        ThreadIndexStore::new(dir.path().join("idx-ok.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );
    {
        let mut rt = rt2.shared.runtime.lock().unwrap();
        rt.meta.harness = "agy".into();
        rt.meta.cwd = ws;
    }
    *rt2.shared.admission_endpoint_for_test.lock().unwrap() =
        Some(admission.endpoint_file.clone());
    let opened = rt2.open("sess.agy.ok");
    assert!(opened.ok, "{opened:?}");
    let eid = opened.execution_id.unwrap();
    let snap = rt2.threads().into_iter().find(|t| t.execution_id == eid).unwrap();
    let model_opt = snap.config_options.iter().find(|o| o.id == "model").unwrap();
    assert_eq!(model_opt.current_value.as_deref(), Some("gemini-2.5-pro"));
    assert_eq!(
        model_opt
            .options
            .iter()
            .find(|c| c.id == "claude-sonnet-4")
            .and_then(|c| c.description.as_deref()),
        Some("third-party via agy")
    );

    // Explicit operator pick via `set_option` succeeds and preserves badge.
    let picked = rt2.set_option(&eid, "model", "claude-sonnet-4");
    assert!(picked.ok, "{picked:?}");
    let snap2 = rt2.threads().into_iter().find(|t| t.execution_id == eid).unwrap();
    let model_opt2 = snap2.config_options.iter().find(|o| o.id == "model").unwrap();
    assert_eq!(model_opt2.current_value.as_deref(), Some("claude-sonnet-4"));
    assert_eq!(
        model_opt2
            .options
            .iter()
            .find(|c| c.id == "claude-sonnet-4")
            .and_then(|c| c.description.as_deref()),
        Some("third-party via agy")
    );

    assert!(crate::acp::commands::is_registered("acp_continue_thread"));
    assert!(rt2.shutdown(Duration::from_secs(2)));
}
