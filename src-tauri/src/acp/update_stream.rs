// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Inbound ACP `session/update` reducer, Channel-1 Tauri event emitter, and
//! Channel-2 bounded activity recorder.

use super::context_bridge::is_k5_context_echo;
use super::integrations::{driver_named, HarnessDriver};
use super::protocol::{
    clip, extract_message_id, push_message_with_id, relative_location, TEXT_LIMIT,
};
use super::turn_settlement::{is_terminal_tool_status, merge_tool_call_update};
use super::turn_watchdog::allow_and_touch_session_update;
use super::types::parse_config_option_choice;
use super::{
    config_option_value_ok, is_continuity_handoff_echo, parse_config_option_dto,
    session_load_replay_went_idle, usable_id, AcpRuntime, ConfigOptionChoiceDto, ConfigOptionDto,
    FileRow, PlanRow,
};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Instant;
use tauri::Emitter;

const OPERATOR: &str = crate::ipc::OPERATOR_WINDOW_LABEL;

impl AcpRuntime {
    pub(in crate::acp) fn apply_update(self: &Arc<Self>, session_id: &str, update: &Value) {
        let kind = update
            .get("sessionUpdate")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let Ok(mut rt) = self.shared.lock_runtime() else {
            return;
        };
        let cwd = rt.meta.cwd.clone();
        let Some(thread_idx) = rt
            .threads
            .iter()
            .position(|thread| thread.acp_session_id == session_id)
        else {
            return;
        };
        let execution_id = rt.threads[thread_idx].execution_id.clone();
        let thread_harness = rt.threads[thread_idx].harness.clone();
        let loading_session = rt.threads[thread_idx].loading_session;
        if !allow_and_touch_session_update(&mut rt, &execution_id, loading_session, kind, update) {
            return;
        }
        if thread_harness == "agy"
            && !loading_session
            && matches!(
                kind,
                "agent_thought_chunk" | "tool_call" | "tool_call_update" | "plan"
            )
            && let Some(ts) = rt.turn_states.get_mut(&execution_id)
        {
            ts.agy_evidence.mark_activity();
        }
        let thread = &mut rt.threads[thread_idx];
        let skip_durable_record = driver_named(&thread.harness)
            .map(|driver| {
                HarnessDriver::is_replay_update(driver, update, thread.loading_session)
            })
            .unwrap_or(false);
        if thread.loading_session && session_load_replay_went_idle(update) {
            thread.loading_session = false;
        }
        match kind {
            "user_message_chunk" => {
                let text = update
                    .pointer("/content/text")
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if text.is_empty() || is_k5_context_echo(text) || is_continuity_handoff_echo(text) {
                    return;
                }
                let msg_id = extract_message_id(update);
                if msg_id.is_some() && thread.consumed_prompt_message_id == msg_id {
                    return;
                }
                let trimmed = text.trim();
                if let Some(expected) = thread.unconsumed_user_prompt.as_deref() {
                    if trimmed == expected {
                        if msg_id.is_some() {
                            thread.consumed_prompt_message_id = msg_id;
                        }
                        thread.unconsumed_user_prompt = None;
                        return;
                    }
                    if let Some(stripped) = expected.strip_prefix(text) {
                        let remainder = stripped.to_string();
                        if msg_id.is_some() {
                            thread.consumed_prompt_message_id = msg_id;
                        }
                        thread.unconsumed_user_prompt = if remainder.is_empty() {
                            None
                        } else {
                            Some(remainder)
                        };
                        return;
                    }
                }
                if thread
                    .messages
                    .last()
                    .is_some_and(|last| last.role == "user" && last.text == trimmed)
                {
                    if msg_id.is_some() {
                        thread.consumed_prompt_message_id = msg_id;
                    }
                    return;
                }
                let coalesces_existing = if let Some(ref mid) = msg_id {
                    thread
                        .messages
                        .iter()
                        .rev()
                        .any(|m| m.role == "user" && m.message_id.as_deref() == Some(mid.as_str()))
                } else {
                    thread.messages.last().is_some_and(|last| {
                        last.role == "user"
                            && last.message_id.is_none()
                            && last.turn_index == thread.turn_index
                            && last.text.chars().count() < TEXT_LIMIT
                    })
                };
                if !coalesces_existing {
                    thread.turn_index = thread.turn_index.saturating_add(1);
                }
                let msg_turn = push_message_with_id(
                    &mut thread.messages,
                    "user",
                    text,
                    msg_id.as_deref(),
                    thread.turn_index,
                );
                let mut payload = json!({
                    "executionId": execution_id,
                    "kind": "message",
                    "role": "user",
                    "text": text.chars().take(TEXT_LIMIT).collect::<String>(),
                    "status": thread.status,
                    "turnIndex": msg_turn,
                });
                if let (Some(mid), Some(obj)) = (msg_id, payload.as_object_mut()) {
                    obj.insert("messageId".into(), json!(mid));
                }
                drop(rt);
                self.emit(payload);
            }
            "agent_message_chunk" | "agent_thought_chunk" => {
                let text = update
                    .pointer("/content/text")
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if text.is_empty() {
                    return;
                }
                let msg_id = extract_message_id(update);
                if kind == "agent_message_chunk"
                    && update
                        .get("role")
                        .or_else(|| update.pointer("/content/role"))
                        .and_then(|value| value.as_str())
                        == Some("user")
                {
                    if is_k5_context_echo(text) || is_continuity_handoff_echo(text) {
                        return;
                    }
                    if msg_id.is_some() && thread.consumed_prompt_message_id == msg_id {
                        return;
                    }
                    if thread
                        .unconsumed_user_prompt
                        .as_deref()
                        .is_some_and(|expected| expected == text.trim())
                        || thread
                            .messages
                            .last()
                            .is_some_and(|last| last.role == "user" && last.text == text.trim())
                    {
                        if msg_id.is_some() {
                            thread.consumed_prompt_message_id = msg_id;
                        }
                        thread.unconsumed_user_prompt = None;
                        return;
                    }
                }
                if msg_id.is_some() && thread.consumed_prompt_message_id == msg_id {
                    return;
                }
                thread.unconsumed_user_prompt = None;
                let role = if kind == "agent_thought_chunk" {
                    if !thread.thinking_active {
                        thread.thinking_active = true;
                        thread.thinking_started_at = Some(Instant::now());
                    }
                    "thought"
                } else {
                    if thread.thinking_active {
                        if let Some(started) = thread.thinking_started_at.take() {
                            thread.thinking_ms = thread
                                .thinking_ms
                                .saturating_add(started.elapsed().as_millis() as u64);
                        }
                        thread.thinking_active = false;
                    }
                    "agent"
                };
                let msg_turn = push_message_with_id(
                    &mut thread.messages,
                    role,
                    text,
                    msg_id.as_deref(),
                    thread.turn_index,
                );
                if role == "agent" {
                    thread.agent_bytes = thread.agent_bytes.saturating_add(text.len());
                }
                let mut payload = json!({
                    "executionId": execution_id,
                    "kind": "message",
                    "role": role,
                    "text": text.chars().take(TEXT_LIMIT).collect::<String>(),
                    "status": thread.status,
                    "turnIndex": msg_turn,
                });
                if let (Some(mid), Some(obj)) = (msg_id.as_ref(), payload.as_object_mut()) {
                    obj.insert("messageId".into(), json!(mid));
                }
                if role == "agent"
                    && thread_harness == "agy"
                    && !loading_session
                    && let Some(ts) = rt.turn_states.get_mut(&execution_id)
                {
                    ts.agy_evidence
                        .record_agent_chunk(text, msg_id.as_deref());
                }
                drop(rt);
                self.disarm_grok_watchdog(&execution_id);
                self.emit(payload);
            }
            "tool_call" | "tool_call_update" => {
                if thread.thinking_active {
                    if let Some(started) = thread.thinking_started_at.take() {
                        thread.thinking_ms = thread
                            .thinking_ms
                            .saturating_add(started.elapsed().as_millis() as u64);
                    }
                    thread.thinking_active = false;
                }
                let merged =
                    merge_tool_call_update(&mut thread.tools, update, &cwd, thread.turn_index);
                let opened = merged.category == "read";
                let path = relative_location(update, &cwd);
                let file_status = if opened { "opened" } else { merged.status.as_str() };
                if let Some(path) = path.clone() {
                    if let Some(existing) = thread.files.iter_mut().find(|file| file.path == path) {
                        if existing.status != "opened" {
                            existing.status = file_status.to_string();
                        }
                    } else {
                        thread.files.push(FileRow {
                            path: path.clone(),
                            status: file_status.to_string(),
                        });
                    }
                    if merged.category == "read" {
                        if !thread.opened_files.iter().any(|file| file.path == path) {
                            thread.opened_files.push(FileRow {
                                path: path.clone(),
                                status: "opened".into(),
                            });
                        }
                    } else if merged.category == "write" {
                        if let Some(existing) = thread
                            .edited_files
                            .iter_mut()
                            .find(|file| file.path == path)
                        {
                            existing.status = merged.status.clone();
                        } else {
                            thread.edited_files.push(FileRow {
                                path: path.clone(),
                                status: merged.status.clone(),
                            });
                        }
                    }
                }
                let raw_kind_lower = merged.name.trim().to_ascii_lowercase();
                let mutating_or_exec = matches!(merged.category.as_str(), "write" | "command")
                    || matches!(
                        raw_kind_lower.as_str(),
                        "create" | "patch" | "replace" | "run" | "exec"
                    );
                let terminal_tool_status = is_terminal_tool_status(&merged.status);
                let any_active_mutating = thread.tools.iter().any(|tool| {
                    let t_name = tool.name.trim().to_ascii_lowercase();
                    !is_terminal_tool_status(&tool.status)
                        && (matches!(tool.category.as_str(), "write" | "command")
                            || matches!(
                                t_name.as_str(),
                                "create" | "patch" | "replace" | "run" | "exec"
                            ))
                });
                let watchdog_tripped = thread.watchdog_tripped;
                let tool_name = merged.name.clone();
                let file_path = path.clone();
                let edits_files = merged.category == "write";
                let status = merged.status.clone();
                let title = merged.title.clone();
                let payload = json!({
                    "executionId": execution_id,
                    "kind": "tool",
                    "toolId": merged.id,
                    "toolName": merged.name,
                    "toolCategory": merged.category,
                    "title": merged.title,
                    "status": merged.status,
                    "target": merged.target,
                    "path": path,
                    "opened": opened,
                    "diff": merged.diff,
                    "sha": merged.sha,
                    "turnIndex": merged.turn_index,
                });
                if thread_harness == "agy"
                    && !loading_session
                    && let Some(ts) = rt.turn_states.get_mut(&execution_id)
                {
                    ts.agy_evidence.record_tool_update(update, &status);
                }
                drop(rt);
                if thread_harness == "grok-build" && !watchdog_tripped {
                    if !terminal_tool_status && mutating_or_exec {
                        self.arm_grok_watchdog(&execution_id, session_id);
                    } else if terminal_tool_status && !any_active_mutating {
                        self.disarm_grok_watchdog(&execution_id);
                    } else if any_active_mutating {
                        self.touch_grok_watchdog(&execution_id);
                    }
                }
                self.emit(payload);
                if !skip_durable_record && (status == "completed" || status == "failed") {
                    self.record(
                        &execution_id,
                        "tool_completed",
                        json!({
                            "label": clip(&title, 60),
                            "toolName": tool_name,
                            "outcome": if status == "completed" { "succeeded" } else { "failed" },
                            "status": "completed",
                            "harness": thread_harness,
                        }),
                    );
                    if edits_files
                        && let Some(path) = file_path {
                            self.record(
                                &execution_id,
                                "file_changed",
                                json!({
                                    "label": "File edit",
                                    "path": path,
                                    "status": "completed",
                                    "harness": thread_harness,
                                }),
                            );
                        }
                }
            }
            "state_update" => {
                let state = update
                    .get("state")
                    .and_then(|value| value.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                let stop_reason = update
                    .get("stopReason")
                    .or_else(|| update.pointer("/_meta/stopReason"))
                    .and_then(|value| value.as_str())
                    .map(|s| s.trim().to_ascii_lowercase());
                let model_id = update
                    .pointer("/_meta/modelId")
                    .or_else(|| update.get("modelId"))
                    .and_then(|value| value.as_str())
                    .map(str::trim)
                    .filter(|s| {
                        !s.is_empty()
                            && s.len() <= 120
                            && !s.chars().any(|c| c.is_whitespace() || c.is_control())
                    })
                    .map(str::to_string);
                if let Some(ref reason) = stop_reason {
                    thread.pending_stop_reason = Some(reason.clone());
                }
                if !thread.watchdog_tripped {
                    let next_status = if stop_reason.as_deref() == Some("cancelled")
                        || state == "cancelled"
                    {
                        Some("interrupted")
                    } else {
                        match state.as_str() {
                            "idle" => Some("idle"),
                            "waiting" => Some("waiting"),
                            "running" | "in_progress" | "active" | "streaming" => Some("running"),
                            _ => stop_reason.as_deref().map(|_| "waiting"),
                        }
                    };
                    if let Some(next_status) = next_status {
                        if next_status != "running" {
                            thread.unconsumed_user_prompt = None;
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
                    }
                }
                if let Some(ref mid) = model_id {
                    for opt in &mut thread.config_options {
                        if opt.id == "model" || opt.category == "model" {
                            opt.current_value = Some(mid.clone());
                        }
                    }
                }
                let final_status = thread.status.clone();
                drop(rt);
                if final_status != "running" {
                    self.disarm_grok_watchdog(&execution_id);
                }
                if let Some(mid) = model_id {
                    self.emit(json!({
                        "executionId": execution_id,
                        "kind": "model",
                        "text": mid,
                        "status": final_status,
                    }));
                }
                self.emit(json!({
                    "executionId": execution_id,
                    "kind": "status",
                    "status": final_status,
                }));
            }
            "plan" => {
                let entries = update
                    .get("entries")
                    .and_then(|value| value.as_array())
                    .cloned()
                    .unwrap_or_default();
                thread.plan = entries
                    .iter()
                    .take(12)
                    .filter_map(|entry| {
                        let title = entry.get("content").and_then(|value| value.as_str())?;
                        let status = entry
                            .get("status")
                            .and_then(|value| value.as_str())
                            .unwrap_or("pending");
                        Some(PlanRow {
                            title: clip(title, 80),
                            status: status.to_string(),
                        })
                    })
                    .collect();
                let step_count = thread.plan.len();
                let payload = json!({
                    "executionId": execution_id,
                    "kind": "plan",
                    "entries": thread.plan,
                    "status": thread.status,
                });
                drop(rt);
                self.emit(payload);
                if skip_durable_record {
                    return;
                }
                self.record(
                    &execution_id,
                    "plan_updated",
                    json!({
                        "label": "Plan updated",
                        "status": "running",
                        "stepCount": step_count,
                        "harness": thread_harness,
                    }),
                );
            }
            "session_info_update" => {
                let title = update
                    .get("title")
                    .or_else(|| update.get("name"))
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if !title.is_empty() {
                    thread.title = clip(title, 80);
                    let payload = json!({
                        "executionId": execution_id,
                        "kind": "title",
                        "title": thread.title,
                    });
                    drop(rt);
                    self.emit(payload);
                    if !skip_durable_record {
                        self.persist_thread_index_row(&execution_id);
                    }
                }
            }
            "usage_update" => {
                let used = update
                    .get("used")
                    .or_else(|| update.get("usedTokens"))
                    .and_then(|value| value.as_u64());
                let size = update
                    .get("size")
                    .or_else(|| update.get("limit"))
                    .and_then(|value| value.as_u64());
                if let (Some(used), Some(size)) = (used, size) {
                    thread.usage = format!("{used}/{size}");
                    let payload = json!({
                        "executionId": execution_id,
                        "kind": "usage",
                        "text": thread.usage,
                    });
                    drop(rt);
                    self.emit(payload);
                }
            }
            "config_option_update" => {
                let mut changed = false;
                if let Some(arr) = update.get("configOptions").and_then(Value::as_array) {
                    let parsed: Vec<ConfigOptionDto> = arr
                        .iter()
                        .take(16)
                        .filter_map(parse_config_option_dto)
                        .collect();
                    if !parsed.is_empty() {
                        thread.config_options = parsed;
                        changed = true;
                    }
                } else if let Some(config_id) = update
                    .get("configId")
                    .or_else(|| update.get("id"))
                    .and_then(Value::as_str)
                    .filter(|value| usable_id(value))
                {
                    let next_value = update
                        .get("currentValue")
                        .or_else(|| update.get("value"))
                        .and_then(Value::as_str)
                        .filter(|value| config_option_value_ok(value))
                        .map(str::to_string);
                    let next_choices: Option<Vec<ConfigOptionChoiceDto>> =
                        update.get("options").and_then(Value::as_array).map(|items| {
                            items
                                .iter()
                                .take(64)
                                .filter_map(parse_config_option_choice)
                                .collect()
                        });
                    if let Some(existing) =
                        thread.config_options.iter_mut().find(|opt| opt.id == config_id)
                    {
                        if let Some(val) = next_value {
                            existing.current_value = Some(val);
                            changed = true;
                        }
                        if let Some(choices) = next_choices {
                            existing.options = choices;
                            changed = true;
                        }
                    } else if let Some(parsed) = parse_config_option_dto(update) {
                        thread.config_options.push(parsed);
                        changed = true;
                    }
                }
                if changed {
                    let raw_snapshot = thread.config_options.clone();
                    let status = thread.status.clone();
                    drop(rt);
                    let normalized =
                        self.normalize_options_for_harness(&thread_harness, &raw_snapshot);
                    if let Ok(mut rt) = self.shared.lock_runtime()
                        && let Some(t) = rt
                            .threads
                            .iter_mut()
                            .find(|t| t.execution_id == execution_id)
                        {
                            t.config_options = normalized.clone();
                        }
                    self.emit_config_options(&execution_id, &normalized, &status);
                }
            }
            "current_mode_update" => {
                if let Some(mode_id) = update
                    .get("currentModeId")
                    .or_else(|| update.get("modeId"))
                    .and_then(Value::as_str)
                    .filter(|value| config_option_value_ok(value))
                {
                    let mut changed = false;
                    if let Some(opt) = thread.config_options.iter_mut().find(|opt| opt.id == "mode")
                    {
                        opt.current_value = Some(mode_id.to_string());
                        changed = true;
                    }
                    if changed {
                        let snapshot = thread.config_options.clone();
                        let status = thread.status.clone();
                        drop(rt);
                        self.emit_config_options(&execution_id, &snapshot, &status);
                    }
                }
            }
            _ => {}
        }
    }

    pub(in crate::acp) fn record(&self, execution_id: &str, activity: &str, body: Value) {
        let Ok(rt) = self.shared.lock_runtime() else {
            return;
        };
        let token = rt.meta.session_token.clone();
        drop(rt);
        let observation_id = uuid::Uuid::new_v4().simple().to_string();
        let payload = build_record_body(execution_id, activity, &observation_id, body);
        #[cfg(test)]
        {
            if let Ok(mut recorded) = self.shared.recorded_for_test.lock() {
                recorded.push(payload.clone());
            }
        }
        if token.is_empty() {
            return;
        }
        let Ok(text) = serde_json::to_string(&payload) else {
            return;
        };
        let _ = self.admission_authority().post_acp_activity(&token, &text);
    }

    pub(in crate::acp) fn emit(&self, payload: Value) {
        #[cfg(test)]
        {
            if let Ok(mut emitted) = self.shared.emitted_for_test.lock() {
                emitted.push(payload.clone());
            }
        }
        let app = self
            .shared
            .lock_runtime()
            .ok()
            .and_then(|rt| rt.app.clone());
        if let Some(app) = app {
            let _ = app.emit_to(OPERATOR, "nous://acp", payload);
        }
    }

    #[allow(dead_code)]
    pub(in crate::acp) fn execution_for_session(&self, session_id: &str) -> Option<String> {
        let Ok(rt) = self.shared.lock_runtime() else {
            return None;
        };
        rt.threads
            .iter()
            .find(|thread| thread.acp_session_id == session_id)
            .map(|thread| thread.execution_id.clone())
    }
}

pub(in crate::acp) fn build_record_body(
    execution_id: &str,
    activity: &str,
    observation_id: &str,
    mut body: Value,
) -> Value {
    if let Some(object) = body.as_object_mut() {
        object.insert("executionId".into(), json!(execution_id));
        object.insert("activity".into(), json!(activity));
        object.insert("observationId".into(), json!(observation_id));
    }
    body
}
