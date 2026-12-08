// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Grok Build (`grok-build`) `_x.ai/*` ACP protocol extensions and silent
//! permission-prompt watchdog.

use crate::acp::protocol::clip;
use crate::acp::turn_watchdog::touch_turn_activity_in_rt;
use crate::acp::{AcpRuntime, GrokWatchdogState};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const GROK_PERMISSION_WATCHDOG_SECS: u64 = 20;

impl AcpRuntime {
    pub fn set_grok_permission_watchdog_timeout(&self, timeout: Duration) {
        if self.shared.is_poisoned() {
            return;
        }
        if let Ok(mut rt) = self.shared.lock_runtime() {
            rt.grok_watchdog_timeout = timeout;
        }
    }

    pub(in crate::acp) fn arm_grok_watchdog(self: &Arc<Self>, execution_id: &str, acp_session_id: &str) {
        let (token, captured_gen, timeout) = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return;
            };
            if let Some(existing) = rt.grok_watchdogs.get_mut(execution_id) {
                existing.last_activity_at = Instant::now();
                return;
            }
            let token = rt.next_watchdog_token;
            rt.next_watchdog_token = rt.next_watchdog_token.saturating_add(1);
            rt.grok_watchdogs.insert(
                execution_id.to_string(),
                GrokWatchdogState {
                    armed_token: token,
                    last_activity_at: Instant::now(),
                },
            );
            (token, rt.generation, rt.grok_watchdog_timeout)
        };
        let exec_id = execution_id.to_string();
        let acp_sid = acp_session_id.to_string();
        let runtime = Arc::clone(self);
        std::thread::spawn(move || {
            loop {
                let sleep_for = {
                    let Ok(mut rt) = runtime.shared.lock_runtime() else {
                        return;
                    };
                    if rt.generation != captured_gen {
                        return;
                    }
                    let Some(entry) = rt.grok_watchdogs.get(&exec_id) else {
                        return;
                    };
                    if entry.armed_token != token {
                        return;
                    }
                    let elapsed = Instant::now().saturating_duration_since(entry.last_activity_at);
                    if elapsed >= timeout {
                        rt.grok_watchdogs.remove(&exec_id);
                        drop(rt);
                        runtime.fire_grok_permission_watchdog(&exec_id, &acp_sid, captured_gen);
                        return;
                    }
                    (timeout - elapsed).min(Duration::from_millis(250))
                };
                std::thread::sleep(sleep_for);
            }
        });
    }

    pub(in crate::acp) fn touch_grok_watchdog(&self, execution_id: &str) {
        let Ok(mut rt) = self.shared.lock_runtime() else {
            return;
        };
        if let Some(entry) = rt.grok_watchdogs.get_mut(execution_id) {
            entry.last_activity_at = Instant::now();
        }
    }

    pub(in crate::acp) fn disarm_grok_watchdog(&self, execution_id: &str) {
        if let Ok(mut rt) = self.shared.lock_runtime() {
            rt.grok_watchdogs.remove(execution_id);
        }
    }

    fn fire_grok_permission_watchdog(
        &self,
        execution_id: &str,
        acp_session_id: &str,
        captured_gen: u64,
    ) {
        let pending_rpc = {
            // Lock order: 1. runtime -> 2. policy.
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return;
            };
            if rt.generation != captured_gen {
                return;
            }
            {
                let Ok(policy_state) = self.shared.lock_policy() else {
                    return;
                };
                let has_pending_permission = policy_state
                    .pending_permissions
                    .values()
                    .any(|entry| entry.execution_id == execution_id);
                if has_pending_permission {
                    return;
                }
            }
            let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            else {
                return;
            };
            if thread.harness != "grok-build" || thread.watchdog_tripped {
                return;
            }
            if thread.thinking_active {
                if let Some(started) = thread.thinking_started_at.take() {
                    thread.thinking_ms = thread
                        .thinking_ms
                        .saturating_add(started.elapsed().as_millis() as u64);
                }
                thread.thinking_active = false;
            }
            thread.status = "interrupted".into();
            thread.watchdog_tripped = true;
            let rpc_id = thread.active_prompt_rpc_id.take();
            rpc_id.and_then(|id| rt.pending.remove(&id).map(|sender| (id, sender)))
        };
        if let Some((id, sender)) = pending_rpc {
            let _ = sender.send(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32000, "message": "grok_not_honoring_permissions" }
            }));
        }
        let _ = self.notify("session/cancel", json!({ "sessionId": acp_session_id }));
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": "interrupted",
            "text": "grok_not_honoring_permissions",
        }));
        self.record(
            execution_id,
            "turn_cancelled",
            json!({
                "label": "Turn cancelled",
                "status": "cancelled",
                "outcome": "blocked",
                "reasonCode": "grok_not_honoring_permissions",
                "harness": "grok-build",
            }),
        );
    }

    pub(in crate::acp) fn handle_xai_prompt_complete(&self, params: &Value) {
        let session_id = params
            .get("sessionId")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let stop_reason = params
            .get("stopReason")
            .and_then(|value| value.as_str())
            .unwrap_or("end_turn")
            .trim()
            .to_ascii_lowercase();
        let (execution_id, status_to_emit) = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return;
            };
            let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|thread| thread.acp_session_id == session_id)
            else {
                return;
            };
            thread.pending_stop_reason = Some(stop_reason.clone());
            thread.unconsumed_user_prompt = None;
            if thread.thinking_active {
                if let Some(started) = thread.thinking_started_at.take() {
                    thread.thinking_ms = thread
                        .thinking_ms
                        .saturating_add(started.elapsed().as_millis() as u64);
                }
                thread.thinking_active = false;
            }
            if !thread.watchdog_tripped {
                thread.status = if stop_reason == "cancelled" {
                    "interrupted".into()
                } else if thread.status == "idle" {
                    "idle".into()
                } else {
                    "waiting".into()
                };
            }
            let exec_id = thread.execution_id.clone();
            let status = thread.status.clone();
            rt.grok_watchdogs.remove(&exec_id);
            (exec_id, status)
        };
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": status_to_emit,
        }));
    }

    pub(in crate::acp) fn handle_xai_queue_changed(&self, params: &Value) {
        let session_id = params
            .get("sessionId")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let queued_count = params
            .get("queuedCount")
            .or_else(|| params.get("count"))
            .or_else(|| params.get("length"))
            .and_then(|value| value.as_u64())
            .map(|n| (n as usize).min(64))
            .or_else(|| {
                params
                    .get("queue")
                    .or_else(|| params.get("entries"))
                    .or_else(|| params.get("items"))
                    .or_else(|| params.get("queuedPrompts"))
                    .and_then(|value| value.as_array())
                    .map(|items| items.len().min(64))
            })
            .unwrap_or(0);
        let (execution_id, status) = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return;
            };
            let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|thread| thread.acp_session_id == session_id)
            else {
                return;
            };
            thread.queued_prompts = queued_count;
            let exec_id = thread.execution_id.clone();
            let status = thread.status.clone();
            if let Some(entry) = rt.grok_watchdogs.get_mut(&exec_id) {
                entry.last_activity_at = Instant::now();
            }
            touch_turn_activity_in_rt(&mut rt, &exec_id);
            (exec_id, status)
        };
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": status,
            "text": format!("queued:{queued_count}"),
        }));
    }

    pub(in crate::acp) fn handle_xai_sessions_changed(&self, params: &Value) {
        let entries = params
            .get("upserted")
            .or_else(|| params.get("sessions"))
            .and_then(|value| value.as_array())
            .cloned()
            .unwrap_or_default();
        if entries.is_empty() {
            return;
        }
        let mut emits: Vec<Value> = Vec::new();
        let mut touch_ids: Vec<String> = Vec::new();
        let mut disarm_ids: Vec<String> = Vec::new();
        {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return;
            };
            for entry in entries.iter().take(16) {
                let entry_sid = entry
                    .get("sessionId")
                    .or_else(|| entry.get("id"))
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if entry_sid.is_empty() {
                    continue;
                }
                let Some(thread) = rt
                    .threads
                    .iter_mut()
                    .find(|thread| thread.acp_session_id == entry_sid)
                else {
                    continue;
                };
                touch_ids.push(thread.execution_id.clone());
                if let Some(title) = entry
                    .get("title")
                    .or_else(|| entry.get("name"))
                    .and_then(|value| value.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    thread.title = clip(title, 80);
                    emits.push(json!({
                        "executionId": thread.execution_id,
                        "kind": "title",
                        "title": thread.title,
                    }));
                }
                if let Some(model) = entry
                    .get("model")
                    .or_else(|| entry.get("modelId"))
                    .or_else(|| entry.pointer("/_meta/modelId"))
                    .and_then(|value| value.as_str())
                    .map(str::trim)
                    .filter(|s| {
                        !s.is_empty()
                            && s.len() <= 120
                            && !s.chars().any(|c| c.is_whitespace() || c.is_control())
                    })
                {
                    for opt in &mut thread.config_options {
                        if opt.id == "model" || opt.category == "model" {
                            opt.current_value = Some(model.to_string());
                        }
                    }
                    emits.push(json!({
                        "executionId": thread.execution_id,
                        "kind": "model",
                        "text": model,
                        "status": thread.status,
                    }));
                }
                if let Some(activity) = entry
                    .get("activity")
                    .or_else(|| entry.get("state"))
                    .or_else(|| entry.get("status"))
                    .and_then(|value| value.as_str())
                    .map(|s| s.trim().to_ascii_lowercase())
                    && !thread.watchdog_tripped {
                        let mapped = match activity.as_str() {
                            "idle" => Some("idle"),
                            "waiting" | "ready" => Some("waiting"),
                            "running" | "busy" | "in_progress" | "active" => Some("running"),
                            "cancelled" | "interrupted" => Some("interrupted"),
                            _ => None,
                        };
                        if let Some(next_status) = mapped {
                            if next_status != "running" {
                                disarm_ids.push(thread.execution_id.clone());
                                if thread.thinking_active {
                                    if let Some(started) = thread.thinking_started_at.take() {
                                        thread.thinking_ms = thread
                                            .thinking_ms
                                            .saturating_add(started.elapsed().as_millis() as u64);
                                    }
                                    thread.thinking_active = false;
                                }
                            }
                            thread.status = next_status.into();
                            emits.push(json!({
                                "executionId": thread.execution_id,
                                "kind": "status",
                                "status": thread.status,
                            }));
                        }
                    }
            }
            for id in touch_ids {
                if let Some(entry) = rt.grok_watchdogs.get_mut(&id) {
                    entry.last_activity_at = Instant::now();
                }
                touch_turn_activity_in_rt(&mut rt, &id);
            }
            for id in disarm_ids {
                rt.grok_watchdogs.remove(&id);
            }
        }
        for payload in emits {
            self.emit(payload);
        }
    }
}
