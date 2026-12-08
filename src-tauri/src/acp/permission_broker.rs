// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! ACP runtime permission broker: operator IPC policy updates, pending-request
//! registry, interactive user-reply wait loop, and Channel-1/2 outcome reporting.
//! Pure policy evaluation remains strictly in `acp/permissions.rs`.

use super::permissions::{
    evaluate_permission, policy_change_fact, resolve_user_permission_choice, PendingPermissionDto,
    PendingPermissionEntry, PermissionEvaluation, PermissionPolicy, PermissionResolution,
};
use super::protocol::clip;
use super::turn_watchdog::{
    should_reject_permission_for_inactive_turn, touch_turn_activity_in_rt,
};
use super::{
    usable_id, AcpReply, AcpRuntime, PendingFallbackReplayEntry, HOST_STATE_POISONED,
};
use serde_json::{json, Value};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

impl AcpRuntime {
    pub fn set_permission_policy(&self, policy: PermissionPolicy) {
        if self.shared.is_poisoned() {
            return;
        }
        if let Ok(mut state) = self.shared.lock_policy() {
            state.permission_policy = policy;
        }
    }

    pub fn permission_policy(&self) -> PermissionPolicy {
        if self.shared.is_poisoned() {
            return PermissionPolicy::fail_closed();
        }
        self.shared
            .lock_policy()
            .map(|state| state.permission_policy)
            .unwrap_or_else(|_| PermissionPolicy::fail_closed())
    }

    pub(in crate::acp) fn try_update_permission_policy(
        &self,
        auto_allow_workspace: bool,
        ask_pathless_commands: bool,
        ask_all_writes: Option<bool>,
    ) -> Result<PermissionPolicy, &'static str> {
        self.shared.check_not_poisoned()?;
        let (execution_id, harness, prev, next) = {
            // Lock order: 1. runtime -> 2. policy. If either is poisoned, no
            // policy mutation or event recording happens.
            let rt = self.shared.lock_runtime()?;
            let mut policy_state = self.shared.lock_policy()?;
            let prev = policy_state.permission_policy;
            let next = PermissionPolicy {
                auto_allow_workspace,
                ask_pathless_commands,
                ask_all_writes: ask_all_writes.unwrap_or(prev.ask_all_writes),
            };
            policy_state.permission_policy = next;
            let (execution_id, harness) = if let Some(last) = rt.threads.last() {
                (last.execution_id.clone(), last.harness.clone())
            } else {
                ("acp.policy".to_string(), rt.meta.harness.clone())
            };
            (execution_id, harness, prev, next)
        };
        let (reason_code, decision, label) = policy_change_fact(prev, next);
        self.record(
            &execution_id,
            "permission_policy_changed",
            json!({
                "label": label,
                "harness": harness,
                "decision": decision,
                "reasonCode": reason_code,
                "status": "active",
            }),
        );
        Ok(next)
    }

    pub fn update_permission_policy(
        &self,
        auto_allow_workspace: bool,
        ask_pathless_commands: bool,
        ask_all_writes: Option<bool>,
    ) -> PermissionPolicy {
        self.try_update_permission_policy(
            auto_allow_workspace,
            ask_pathless_commands,
            ask_all_writes,
        )
        .unwrap_or_else(|_| PermissionPolicy::fail_closed())
    }

    pub fn pending_permissions(&self, execution_id: Option<&str>) -> Vec<PendingPermissionDto> {
        if self.shared.is_poisoned() {
            return Vec::new();
        }
        let Ok(policy_state) = self.shared.lock_policy() else {
            return Vec::new();
        };
        let mut items: Vec<PendingPermissionDto> = policy_state
            .pending_permissions
            .iter()
            .filter(|(_, entry)| execution_id.is_none_or(|id| entry.execution_id == id))
            .map(|(request_id, entry)| entry.to_dto(request_id))
            .collect();
        items.sort_by(|a, b| {
            a.execution_id
                .cmp(&b.execution_id)
                .then_with(|| a.request_id.cmp(&b.request_id))
        });
        items
    }

    pub fn respond_permission(
        &self,
        request_id: &str,
        option_id: &str,
        allow_in_thread: bool,
    ) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        if !usable_id(request_id) {
            return AcpReply::failure("unknown_request");
        }
        let (entry, resolution) = {
            let Ok(mut policy_state) = self.shared.lock_policy() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            let Some(entry_ref) = policy_state.pending_permissions.get(request_id) else {
                return AcpReply::failure("unknown_request");
            };
            let (resolution, should_grant_thread) =
                match resolve_user_permission_choice(entry_ref, option_id, allow_in_thread) {
                    Ok(res) => res,
                    Err(reason) => return AcpReply::failure(reason),
                };
            let Some(entry) = policy_state.pending_permissions.remove(request_id) else {
                return AcpReply::failure("unknown_request");
            };
            if should_grant_thread {
                policy_state
                    .thread_grants
                    .grant(&entry.execution_id, entry.tool_kind, Instant::now());
            }
            (entry, resolution)
        };
        let status = match &resolution {
            PermissionResolution::Resolved { decision, .. } => *decision,
            PermissionResolution::Aborted => "denied",
        };
        let execution_id = entry.execution_id.clone();
        let harness = entry.harness.clone();
        self.touch_turn_activity(&execution_id);
        let _ = entry.sender.send(resolution);
        AcpReply::success(Some(execution_id), &harness, status)
    }

    pub(in crate::acp) fn clear_thread_grants_and_pending(&self, execution_id: &str) {
        let (aborted, aborted_replays) = {
            let Ok(mut policy_state) = self.shared.lock_policy() else {
                return;
            };
            policy_state.thread_grants.clear_execution(execution_id);
            let perm_keys: Vec<String> = policy_state
                .pending_permissions
                .iter()
                .filter(|(_, entry)| entry.execution_id == execution_id)
                .map(|(k, _)| k.clone())
                .collect();
            let aborted: Vec<PendingPermissionEntry> = perm_keys
                .into_iter()
                .filter_map(|key| policy_state.pending_permissions.remove(&key))
                .collect();
            let replay_keys: Vec<String> = policy_state
                .pending_fallback_replays
                .iter()
                .filter(|(_, entry)| entry.execution_id == execution_id)
                .map(|(k, _)| k.clone())
                .collect();
            let aborted_replays: Vec<PendingFallbackReplayEntry> = replay_keys
                .into_iter()
                .filter_map(|key| policy_state.pending_fallback_replays.remove(&key))
                .collect();
            (aborted, aborted_replays)
        };
        for entry in aborted {
            let _ = entry.sender.send(PermissionResolution::Aborted);
        }
        for replay in aborted_replays {
            let _ = replay.sender.send(false);
        }
    }

    pub(in crate::acp) fn handle_permission_request(
        self: &Arc<Self>,
        id: Value,
        params: &Value,
    ) {
        let cancel_reply = || {
            let _ = self.write_line(
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "outcome": { "outcome": "cancelled" } }
                })
                .to_string(),
            );
        };
        if self.shared.is_poisoned() {
            cancel_reply();
            return;
        }
        let session_id = params
            .get("sessionId")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let title = clip(
            params
                .pointer("/toolCall/title")
                .or_else(|| params.get("title"))
                .and_then(|value| value.as_str())
                .unwrap_or("Permission"),
            80,
        );
        let thread_info = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                cancel_reply();
                return;
            };
            let found = rt
                .threads
                .iter()
                .find(|thread| thread.acp_session_id == session_id)
                .map(|thread| (thread.execution_id.clone(), thread.harness.clone()));
            if let Some((ref exec_id, _)) = found {
                if should_reject_permission_for_inactive_turn(&rt, exec_id) {
                    drop(rt);
                    cancel_reply();
                    return;
                }
                rt.grok_watchdogs.remove(exec_id);
                touch_turn_activity_in_rt(&mut rt, exec_id);
            }
            found.map(|(exec_id, harness)| (exec_id, harness, rt.meta.cwd.clone(), rt.generation))
        };
        let Some((execution_id, thread_harness, cwd, captured_gen)) = thread_info else {
            cancel_reply();
            return;
        };

        let outcome = {
            let Ok(mut policy_state) = self.shared.lock_policy() else {
                cancel_reply();
                return;
            };
            let policy = policy_state.permission_policy;
            evaluate_permission(
                params,
                &cwd,
                &policy,
                &mut policy_state.thread_grants,
                &execution_id,
                Instant::now(),
            )
        };

        if outcome.expired_thread_grant {
            self.record_permission_decided(
                &execution_id,
                &thread_harness,
                "denied",
                "thread_allow_expired",
                outcome.tool_kind,
                "cancelled",
            );
        }

        match outcome.evaluation {
            PermissionEvaluation::Allowed {
                reason_code,
                outcome_json,
            } => {
                let _ = self.write_line(
                    &json!({ "jsonrpc": "2.0", "id": id, "result": outcome_json }).to_string(),
                );
                self.emit_permission_outcome(&execution_id, None, &title, "allowed", "completed");
                self.record_permission_decided(
                    &execution_id,
                    &thread_harness,
                    "allowed",
                    reason_code,
                    outcome.tool_kind,
                    "completed",
                );
            }
            PermissionEvaluation::Denied {
                reason_code,
                outcome_json,
            } => {
                let _ = self.write_line(
                    &json!({ "jsonrpc": "2.0", "id": id, "result": outcome_json }).to_string(),
                );
                self.emit_permission_outcome(&execution_id, None, &title, "denied", "cancelled");
                self.record_permission_decided(
                    &execution_id,
                    &thread_harness,
                    "denied",
                    reason_code,
                    outcome.tool_kind,
                    "cancelled",
                );
            }
            PermissionEvaluation::AskUser {
                reason_code,
                category,
                target,
                allow_thread_option,
                options_from_harness,
                options,
            } => {
                let request_id = uuid::Uuid::new_v4().simple().to_string();
                let (tx, rx) = mpsc::channel();
                let emit_options = options.clone();
                let timeout = {
                    let Ok(mut policy_state) = self.shared.lock_policy() else {
                        cancel_reply();
                        return;
                    };
                    let timeout = policy_state.permission_timeout;
                    policy_state.pending_permissions.insert(
                        request_id.clone(),
                        PendingPermissionEntry {
                            execution_id: execution_id.clone(),
                            harness: thread_harness.clone(),
                            tool_kind: outcome.tool_kind,
                            category,
                            title: title.clone(),
                            target: target.clone(),
                            reason_code,
                            allow_thread_option,
                            options_from_harness,
                            options,
                            sender: tx,
                        },
                    );
                    timeout
                };
                self.emit(json!({
                    "executionId": execution_id,
                    "kind": "permission_pending",
                    "requestId": request_id,
                    "title": title,
                    "category": category,
                    "target": target,
                    "reasonCode": reason_code,
                    "toolKind": outcome.tool_kind,
                    "allowThreadOption": allow_thread_option,
                    "options": emit_options,
                }));
                let runtime = Arc::clone(self);
                let tool_kind = outcome.tool_kind;
                std::thread::spawn(move || {
                    runtime.wait_for_permission_reply(
                        id,
                        request_id,
                        execution_id,
                        thread_harness,
                        tool_kind,
                        title,
                        captured_gen,
                        timeout,
                        rx,
                    );
                });
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn wait_for_permission_reply(
        &self,
        id: Value,
        request_id: String,
        execution_id: String,
        harness: String,
        tool_kind: &'static str,
        title: String,
        captured_gen: u64,
        timeout: Duration,
        rx: Receiver<PermissionResolution>,
    ) {
        let resolved = match rx.recv_timeout(timeout) {
            Ok(res) => Some(res),
            Err(RecvTimeoutError::Timeout) => {
                let Ok(mut policy_state) = self.shared.lock_policy() else {
                    return;
                };
                let removed = policy_state.pending_permissions.remove(&request_id);
                drop(policy_state);
                if removed.is_some() {
                    Some(PermissionResolution::Resolved {
                        outcome_json: json!({ "outcome": { "outcome": "cancelled" } }),
                        decision: "denied",
                        reason_code: "permission_timeout",
                    })
                } else {
                    rx.try_recv().ok()
                }
            }
            Err(RecvTimeoutError::Disconnected) => None,
        };
        let Some(resolution) = resolved else {
            return;
        };
        let Ok(rt) = self.shared.lock_runtime() else {
            return;
        };
        if rt.generation != captured_gen {
            return;
        }
        drop(rt);
        self.touch_turn_activity(&execution_id);
        match resolution {
            PermissionResolution::Resolved {
                outcome_json,
                decision,
                reason_code,
            } => {
                let status = if decision == "allowed" {
                    "completed"
                } else {
                    "cancelled"
                };
                let _ = self.write_line(
                    &json!({ "jsonrpc": "2.0", "id": id, "result": outcome_json }).to_string(),
                );
                self.emit_permission_outcome(
                    &execution_id,
                    Some(&request_id),
                    &title,
                    decision,
                    status,
                );
                self.record_permission_decided(
                    &execution_id,
                    &harness,
                    decision,
                    reason_code,
                    tool_kind,
                    status,
                );
            }
            PermissionResolution::Aborted => {
                let _ = self.write_line(
                    &json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "outcome": { "outcome": "cancelled" } }
                    })
                    .to_string(),
                );
                self.emit_permission_outcome(
                    &execution_id,
                    Some(&request_id),
                    &title,
                    "denied",
                    "cancelled",
                );
                self.record_permission_decided(
                    &execution_id,
                    &harness,
                    "denied",
                    "user_denied",
                    tool_kind,
                    "cancelled",
                );
            }
        }
    }

    fn emit_permission_outcome(
        &self,
        execution_id: &str,
        request_id: Option<&str>,
        title: &str,
        decision: &str,
        status: &str,
    ) {
        let mut payload = json!({
            "executionId": execution_id,
            "kind": "permission",
            "title": clip(title, 80),
            "decision": decision,
            "status": status,
        });
        if let (Some(req_id), Some(obj)) = (request_id, payload.as_object_mut()) {
            obj.insert("requestId".into(), json!(req_id));
        }
        self.emit(payload);
    }

    fn record_permission_decided(
        &self,
        execution_id: &str,
        harness: &str,
        decision: &str,
        reason_code: &str,
        tool_kind: &str,
        status: &str,
    ) {
        self.record(
            execution_id,
            "permission_decided",
            json!({
                "label": "Permission decided",
                "harness": harness,
                "decision": decision,
                "reasonCode": reason_code,
                "toolKind": tool_kind,
                "status": status,
            }),
        );
    }
}
