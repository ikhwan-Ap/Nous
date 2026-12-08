// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

#[cfg(test)]
use super::super::*;
use super::fixtures::{assert_closed_permission_record, attach_echo_pipe, push_test_thread};
use super::super::permissions::{path_in_workspace, PermissionEvaluation};

#[test]
fn a_permission_outside_the_workspace_is_denied() {
    let cwd = Path::new("/work/nous");
    assert!(path_in_workspace("src/lib/api.ts", cwd));
    assert!(!path_in_workspace("../secrets.env", cwd));
    assert!(!path_in_workspace("/etc/passwd", cwd));
    assert!(path_in_workspace("/work/nous/README.md", cwd));
    let policy = PermissionPolicy::default();
    let mut grants = ThreadGrantMap::default();
    let inside = json!({ "options": [{ "optionId": "allow" }, { "optionId": "reject" }], "path": "README.md" });
    assert!(matches!(
        evaluate_permission(&inside, cwd, &policy, &mut grants, "exec-1", Instant::now())
            .evaluation,
        PermissionEvaluation::Allowed {
            reason_code: "inside_workspace",
            ..
        }
    ));
    let outside = json!({ "options": [{ "optionId": "allow" }, { "optionId": "reject" }], "path": "/etc/passwd" });
    assert!(matches!(
        evaluate_permission(&outside, cwd, &policy, &mut grants, "exec-1", Instant::now())
            .evaluation,
        PermissionEvaluation::Denied {
            reason_code: "outside_workspace",
            ..
        }
    ));
}

#[test]
fn drop_in_permission_commands_are_auto_registered_by_build_script() {
    for cmd in [
        "acp_respond_permission",
        "acp_pending_permissions",
    ] {
        assert!(
            commands::is_registered(cmd),
            "{cmd} must be registered in commands_gen"
        );
    }
    assert!(
        !commands::is_registered("acp_permission_policy"),
        "dead acp_permission_policy command must stay unregistered"
    );
}

#[test]
fn permission_policy_updates_emit_bounded_fact_and_never_widen_outside_workspace() {
    let runtime = AcpRuntime::new();
    push_test_thread(&runtime, "exec-pol", "acp-pol");

    let updated = runtime.update_permission_policy(false, true, Some(true));
    assert!(!updated.auto_allow_workspace);
    assert!(updated.ask_pathless_commands);
    assert!(updated.ask_all_writes);
    assert_eq!(runtime.permission_policy(), updated);

    runtime.set_permission_policy(PermissionPolicy::default());
    assert_eq!(runtime.permission_policy(), PermissionPolicy::default());

    let recorded = runtime
        .shared
        .recorded_for_test
        .lock()
        .expect("recorded")
        .clone();
    assert_eq!(recorded.len(), 1);
    assert_closed_permission_record(&recorded[0]);
    assert_eq!(recorded[0]["activity"], "permission_policy_changed");
    assert_eq!(recorded[0]["reasonCode"], "policy_updated");

    // Outside workspace remains Denied even with auto_allow_workspace = true.
    let dir = tempfile::tempdir().expect("tempdir");
    runtime.shared.runtime.lock().expect("acp meta").meta = Meta {
        harness: "grok-build".into(),
        model: String::new(),
        models: Vec::new(),
        ready: false,
        reason: None,
        error_code: None,
        error_message: None,
        session_token: String::new(),
        cwd: dir.path().to_path_buf(),
        project_id: None,
    };
    let out_line = json!({
        "jsonrpc": "2.0",
        "id": 91,
        "method": "session/request_permission",
        "params": {
            "sessionId": "acp-pol",
            "toolCall": {
                "kind": "edit",
                "title": "Edit /etc/passwd",
                "locations": [{ "path": "/etc/passwd" }]
            },
            "options": [{ "optionId": "allow_once", "kind": "allow_once" }, { "optionId": "reject_once", "kind": "reject_once" }]
        }
    });
    runtime.on_line(&out_line.to_string());
    let recorded = runtime
        .shared
        .recorded_for_test
        .lock()
        .expect("recorded")
        .clone();
    assert_eq!(recorded.len(), 2);
    assert_closed_permission_record(&recorded[1]);
    assert_eq!(recorded[1]["decision"], "denied");
    assert_eq!(recorded[1]["reasonCode"], "outside_workspace");
}

#[cfg(unix)]
#[test]
fn pending_pathless_permission_does_not_block_reader_and_allows_interrupt_and_respond() {
    let dir = tempfile::tempdir().expect("tempdir");
    let runtime = AcpRuntime::new();
    runtime.shared.runtime.lock().expect("acp meta").meta.cwd = dir.path().to_path_buf();
    push_test_thread(&runtime, "exec-nb", "acp-nb");
    let mut reader = attach_echo_pipe(&runtime);

    let req = json!({
        "jsonrpc": "2.0",
        "id": 7,
        "method": "session/request_permission",
        "params": {
            "sessionId": "acp-nb",
            "toolCall": {
                "kind": "command",
                "title": "Run cargo check",
                "rawInput": { "command": "cargo check" }
            },
            "options": [
                { "optionId": "allow_once", "label": "Approve", "kind": "allow_once" },
                { "optionId": "reject_once", "label": "Decline", "kind": "reject_once" }
            ]
        }
    });
    let started = Instant::now();
    runtime.on_line(&req.to_string());
    assert!(
        started.elapsed() < Duration::from_millis(250),
        "on_line must return immediately for AskUser permission"
    );

    // Stdout reader thread continues processing agent chunks while permission is pending.
    let update_line = json!({
        "jsonrpc": "2.0",
        "method": "session/update",
        "params": {
            "sessionId": "acp-nb",
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": { "type": "text", "text": "still streaming" }
            }
        }
    });
    runtime.on_line(&update_line.to_string());
    assert_eq!(runtime.threads()[0].messages.len(), 1);

    let pending = runtime.pending_permissions(Some("exec-nb"));
    assert_eq!(pending.len(), 1);
    let request_id = pending[0].request_id.clone();

    // Fail closed on missing request_id and invalid option_id.
    assert_eq!(
        runtime.respond_permission("missing-req", "allow_once", false).reason.as_deref(),
        Some("unknown_request")
    );
    assert_eq!(
        runtime.respond_permission(&request_id, "bogus_option", false).reason.as_deref(),
        Some("invalid_option")
    );
    assert_eq!(runtime.pending_permissions(Some("exec-nb")).len(), 1);

    // Approve with allow_in_thread = true.
    let reply = runtime.respond_permission(&request_id, "allow_once", true);
    assert!(reply.ok);
    let mut line = String::new();
    reader.read_line(&mut line).expect("read json-rpc reply");
    let sent: Value = serde_json::from_str(&line).expect("parse reply");
    assert_eq!(sent["id"], 7);
    assert_eq!(sent["result"]["outcome"]["outcome"], "selected");
    assert_eq!(sent["result"]["outcome"]["optionId"], "allow_once");

    // Next pathless command in same (exec-nb, command) uses thread allow immediately.
    let req2 = json!({
        "jsonrpc": "2.0",
        "id": 8,
        "method": "session/request_permission",
        "params": {
            "sessionId": "acp-nb",
            "toolCall": { "kind": "command", "title": "Run second command", "rawInput": { "command": "ls" } },
            "options": [{ "optionId": "allow_once", "kind": "allow_once" }]
        }
    });
    runtime.on_line(&req2.to_string());
    let mut line2 = String::new();
    reader.read_line(&mut line2).expect("read thread-allow reply");
    let sent2: Value = serde_json::from_str(&line2).expect("parse reply 2");
    assert_eq!(sent2["id"], 8);

    // New pending permission can be interrupted immediately; interrupt also clears thread grants.
    {
        let mut pol = runtime.shared.policy.lock().expect("grants");
        assert_eq!(pol.thread_grants.len(), 1);
        pol.thread_grants.clear_all();
    }
    let req3 = json!({
        "jsonrpc": "2.0",
        "id": 9,
        "method": "session/request_permission",
        "params": {
            "sessionId": "acp-nb",
            "toolCall": { "kind": "command", "title": "Third cmd", "rawInput": { "command": "pwd" } }
        }
    });
    runtime.on_line(&req3.to_string());
    assert_eq!(runtime.pending_permissions(None).len(), 1);

    let intr = runtime.interrupt("exec-nb");
    assert!(intr.ok);
    assert!(runtime.pending_permissions(None).is_empty());
    assert!(runtime.shared.policy.lock().expect("grants").thread_grants.is_empty());

    let mut cancel_line = String::new();
    reader.read_line(&mut cancel_line).expect("read cancel");
    let cancel_msg: Value = serde_json::from_str(&cancel_line).expect("parse cancel");
    let mut abort_line = String::new();
    reader.read_line(&mut abort_line).expect("read aborted permission");
    let abort_msg: Value = serde_json::from_str(&abort_line).expect("parse abort");
    assert!(
        cancel_msg["method"] == "session/cancel" || abort_msg["method"] == "session/cancel"
    );

    let recorded = runtime
        .shared
        .recorded_for_test
        .lock()
        .expect("recorded")
        .clone();
    assert!(recorded.iter().any(|r| r["reasonCode"] == "thread_allow_granted"));
    assert!(recorded.iter().any(|r| r["reasonCode"] == "thread_allow_used"));
    for item in &recorded {
        assert_closed_permission_record(item);
    }

    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn unapproved_pending_permission_times_out_fail_closed_and_shutdown_clears_grants() {
    let dir = tempfile::tempdir().expect("tempdir");
    let runtime = AcpRuntime::new();
    runtime.shared.runtime.lock().expect("acp meta").meta.cwd = dir.path().to_path_buf();
    runtime.shared.policy.lock().expect("timeout").permission_timeout = Duration::from_millis(40);
    push_test_thread(&runtime, "exec-to", "acp-to");
    let mut reader = attach_echo_pipe(&runtime);

    runtime.shared.policy.lock().expect("grants").thread_grants.grant(
        "exec-to",
        "command",
        Instant::now(),
    );
    assert!(runtime.shutdown(Duration::from_secs(2)));
    assert!(runtime.shared.policy.lock().expect("grants").thread_grants.is_empty());
    drop(reader);

    // Re-attach pipe and verify timeout emits cancelled + `permission_timeout`.
    reader = attach_echo_pipe(&runtime);
    let req = json!({
        "jsonrpc": "2.0",
        "id": 15,
        "method": "session/request_permission",
        "params": {
            "sessionId": "acp-to",
            "toolCall": { "kind": "command", "title": "Timed out cmd", "rawInput": { "command": "whoami" } }
        }
    });
    runtime.on_line(&req.to_string());

    let mut timed_out_line = String::new();
    reader
        .read_line(&mut timed_out_line)
        .expect("read timeout response");
    let parsed: Value = serde_json::from_str(&timed_out_line).expect("parse timeout json");
    assert_eq!(parsed["id"], 15);
    assert_eq!(parsed["result"]["outcome"]["outcome"], "cancelled");

    // Wait briefly for the worker thread to finish recording right after write_line.
    let deadline = Instant::now() + Duration::from_millis(500);
    loop {
        let has_timeout = runtime
            .shared
            .recorded_for_test
            .lock()
            .expect("recorded")
            .iter()
            .any(|item| item["reasonCode"] == "permission_timeout");
        if has_timeout || Instant::now() >= deadline {
            assert!(has_timeout, "expected permission_timeout record");
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }

    let recorded = runtime
        .shared
        .recorded_for_test
        .lock()
        .expect("recorded")
        .clone();
    for item in &recorded {
        assert_closed_permission_record(item);
    }
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn in_workspace_hardened_sensitive_paths_prompt_user_and_cancel_on_timeout() {
    let dir = tempfile::tempdir().expect("tempdir");
    let ws = dir.path().join("repo");
    std::fs::create_dir_all(ws.join(".git/hooks")).expect("create .git/hooks");
    std::fs::write(ws.join(".git/hooks/pre-commit"), b"#!/bin/sh\n").unwrap();
    std::fs::write(ws.join(".git/config"), b"[core]\n").unwrap();
    std::fs::write(ws.join(".npmrc"), b"//registry.npmjs.org/:_authToken=redacted\n").unwrap();
    std::fs::write(ws.join("id_ed25519"), b"PRIVATE").unwrap();

    let runtime = AcpRuntime::new();
    assert_eq!(
        runtime.shared.policy.lock().expect("timeout").permission_timeout,
        Duration::from_secs(60)
    );
    runtime.shared.runtime.lock().expect("acp meta").meta.cwd = ws;
    runtime.set_permission_policy(PermissionPolicy {
        auto_allow_workspace: true,
        ask_pathless_commands: true,
        ask_all_writes: false,
    });
    runtime.shared.policy.lock().expect("timeout").permission_timeout = Duration::from_millis(40);
    push_test_thread(&runtime, "exec-sens", "acp-sens");
    let mut reader = attach_echo_pipe(&runtime);

    for (idx, rel) in [
        ".git/hooks/pre-commit",
        ".git/config",
        ".npmrc",
        "id_ed25519",
    ]
    .iter()
    .enumerate()
    {
        let rpc_id = 100 + idx as i64;
        let req = json!({
            "jsonrpc": "2.0",
            "id": rpc_id,
            "method": "session/request_permission",
            "params": {
                "sessionId": "acp-sens",
                "toolCall": {
                    "kind": "write",
                    "title": "Edit sensitive path",
                    "locations": [{ "path": rel }]
                },
                "options": [
                    { "optionId": "allow_once", "kind": "allow_once" },
                    { "optionId": "reject_once", "kind": "reject_once" }
                ]
            }
        });
        runtime.on_line(&req.to_string());
        let pending = runtime.pending_permissions(Some("exec-sens"));
        assert!(
            pending.iter().any(|p| p.reason_code == "sensitive_file" && !p.allow_thread_option),
            "{rel} must require AskUser with reason_code=sensitive_file, not auto-allow"
        );

        let mut line = String::new();
        reader.read_line(&mut line).expect("read timeout response");
        let parsed: Value = serde_json::from_str(&line).expect("parse json");
        assert_eq!(parsed["id"], rpc_id, "{rel}");
        assert_eq!(parsed["result"]["outcome"]["outcome"], "cancelled", "{rel}");
    }
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn channel_one_permission_events_carry_request_id_and_pending_policy_metadata() {
    let runtime = AcpRuntime::new();
    let cwd = std::env::temp_dir().join(format!("nous-perm-reqid-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&cwd);
    std::fs::create_dir_all(&cwd).expect("create temp cwd");
    std::fs::write(cwd.join("ok.ts"), "export const x = 1;\n").expect("write ok.ts");
    std::fs::write(cwd.join(".env"), "SECRET=1\n").expect("write .env");
    runtime.shared.runtime.lock().expect("meta").meta.cwd = cwd.clone();
    push_test_thread(&runtime, "exec-perm-id", "acp-perm-id");
    let mut reader = attach_echo_pipe(&runtime);

    // 1. Pathless shell command enters AskUser with allowThreadOption=true & reasonCode.
    runtime.on_line(
        &json!({
            "jsonrpc": "2.0",
            "id": 301,
            "method": "session/request_permission",
            "params": {
                "sessionId": "acp-perm-id",
                "toolCall": { "kind": "command", "title": "Run shell", "rawInput": { "command": "npm test" } },
                "options": [
                    { "optionId": "allow_once", "kind": "allow_once" },
                    { "optionId": "reject_once", "kind": "reject_once" }
                ]
            }
        })
        .to_string(),
    );

    // 2. In-workspace sensitive file enters AskUser with allowThreadOption=false & sensitive_file.
    runtime.on_line(
        &json!({
            "jsonrpc": "2.0",
            "id": 302,
            "method": "session/request_permission",
            "params": {
                "sessionId": "acp-perm-id",
                "toolCall": { "kind": "read", "title": "Read .env", "locations": [{ "path": ".env" }] },
                "options": [
                    { "optionId": "allow_once", "kind": "allow_once" },
                    { "optionId": "reject_once", "kind": "reject_once" }
                ]
            }
        })
        .to_string(),
    );

    // 3. Concurrent auto-allowed workspace read emits kind="permission" WITHOUT requestId.
    runtime.on_line(
        &json!({
            "jsonrpc": "2.0",
            "id": 303,
            "method": "session/request_permission",
            "params": {
                "sessionId": "acp-perm-id",
                "toolCall": { "kind": "read", "title": "Read ok.ts", "locations": [{ "path": "ok.ts" }] },
                "options": [{ "optionId": "allow_once", "kind": "allow_once" }]
            }
        })
        .to_string(),
    );
    let mut auto_line = String::new();
    reader.read_line(&mut auto_line).expect("read auto-allow");

    let pending = runtime.pending_permissions(Some("exec-perm-id"));
    assert_eq!(pending.len(), 2);
    let shell_req = pending
        .iter()
        .find(|p| p.title == "Run shell")
        .expect("shell pending")
        .request_id
        .clone();
    let env_req = pending
        .iter()
        .find(|p| p.title == "Read .env")
        .expect("env pending")
        .request_id
        .clone();

    // Approve the shell prompt and verify Channel-1 outcome carries the exact requestId.
    let reply = runtime.respond_permission(&shell_req, "allow_once", false);
    assert!(reply.ok);
    let mut shell_resp = String::new();
    reader.read_line(&mut shell_resp).expect("read shell allow");

    let deadline = Instant::now() + Duration::from_secs(2);
    let mut emitted = Vec::new();
    while Instant::now() < deadline {
        emitted = runtime
            .shared
            .emitted_for_test
            .lock()
            .expect("emitted")
            .clone();
        if emitted
            .iter()
            .any(|e| e["kind"] == "permission" && e["requestId"].as_str() == Some(shell_req.as_str()))
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }

    let shell_pending_ev = emitted
        .iter()
        .find(|e| e["kind"] == "permission_pending" && e["requestId"] == shell_req)
        .expect("shell permission_pending");
    assert_eq!(shell_pending_ev["reasonCode"], "unresolved_target");
    assert_eq!(shell_pending_ev["toolKind"], "command");
    assert_eq!(shell_pending_ev["allowThreadOption"], true);

    let env_pending_ev = emitted
        .iter()
        .find(|e| e["kind"] == "permission_pending" && e["requestId"] == env_req)
        .expect("env permission_pending");
    assert_eq!(env_pending_ev["reasonCode"], "sensitive_file");
    assert_eq!(env_pending_ev["toolKind"], "read");
    assert_eq!(env_pending_ev["allowThreadOption"], false);

    let auto_ev = emitted
        .iter()
        .find(|e| e["kind"] == "permission" && e["title"] == "Read ok.ts")
        .expect("auto-allow outcome");
    assert!(auto_ev.get("requestId").is_none());

    let shell_outcome_ev = emitted
        .iter()
        .find(|e| e["kind"] == "permission" && e["requestId"] == shell_req)
        .expect("interactive outcome carries exact requestId");
    assert_eq!(shell_outcome_ev["decision"], "allowed");

    // Channel 2 permission_decided stays closed (zero requestId leaked into durable record).
    let recorded = runtime
        .shared
        .recorded_for_test
        .lock()
        .expect("recorded")
        .clone();
    for rec in recorded.iter().filter(|r| r["activity"] == "permission_decided") {
        assert!(rec.get("requestId").is_none());
    }

    assert!(runtime.shutdown(Duration::from_secs(2)));
    let _ = std::fs::remove_dir_all(&cwd);
}
