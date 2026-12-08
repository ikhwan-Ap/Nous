// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Tool-call row merging, turn-end settlement, late-update ID isolation, rich
//! error detail, and client-side follow-up queue settlement (`US-23 / G5`).

use super::integrations::antigravity::turn_outcome::AgyTurnFailure;
use super::protocol::{
    classify_tool_category, clip, tool_diff, tool_sha, tool_target, RpcError,
};
use super::turn_watchdog::{
    record_closed_turn_ids, ActivePromptControl, REASON_HARNESS_KILLED_AFTER_CANCEL,
    REASON_TURN_IDLE_TIMEOUT, REASON_TURN_MAX_DURATION_EXCEEDED,
};
use super::{AcpReply, AcpRuntime, Thread, ToolRow, HOST_STATE_POISONED};
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use std::path::Path;

/// Maximum client-side follow-up prompts queued per thread while a turn runs (US-23 / G5).
pub const MAX_QUEUED_FOLLOWUPS: usize = 8;

/// Maximum characters surfaced per queued follow-up preview in `ThreadSnapshot` / IPC.
const QUEUED_PREVIEW_CHARS: usize = 200;

/// Maximum characters preserved for a normalized ACP `toolCallId` (matching
/// `messageId` and frontend `optionalId`, accommodating 92-char `agy` IDs).
pub(in crate::acp) const TOOL_ID_LIMIT: usize = 160;

/// Display fallback used only when a tool frame omits `toolCallId`. Never
/// recorded in or checked against `closed_tool_ids`.
pub(in crate::acp) const TOOL_ID_FALLBACK: &str = "tool";

/// Normalize an explicit ACP `toolCallId` (trim + clip to `TOOL_ID_LIMIT`).
/// Returns `None` when absent or empty so callers share one exact key for
/// lookup, insert, closed-ID recording, and closed-ID filtering.
pub(in crate::acp) fn normalize_explicit_tool_id(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(clip(trimmed, TOOL_ID_LIMIT))
}

/// Format bounded single-line previews of queued follow-up messages for Channel-1 DTOs.
pub(in crate::acp) fn queued_message_previews(queue: &VecDeque<String>) -> Vec<String> {
    queue
        .iter()
        .take(MAX_QUEUED_FOLLOWUPS)
        .map(|text| {
            let single_line: String = text
                .chars()
                .map(|c| if c.is_whitespace() { ' ' } else { c })
                .filter(|c| !c.is_control())
                .collect();
            clip(single_line.trim(), QUEUED_PREVIEW_CHARS)
        })
        .collect()
}

/// Optional rich error context attached to a turn failure (G1 / G3) for
/// Channel-1 `AcpReply` and `kind: "error"` IPC emission (never persisted to `nous_events`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(in crate::acp) struct TurnErrorDetail {
    pub(in crate::acp) rpc_code: Option<i64>,
    pub(in crate::acp) provider_code: Option<String>,
    pub(in crate::acp) message: Option<String>,
    pub(in crate::acp) reset_at: Option<String>,
}

impl TurnErrorDetail {
    pub(in crate::acp) fn from_agy_failure(failure: &AgyTurnFailure) -> Self {
        Self {
            rpc_code: None,
            provider_code: failure.code.clone(),
            message: Some(failure.message.clone()),
            reset_at: failure.reset_at.clone(),
        }
    }

    pub(in crate::acp) fn from_rpc_error(err: &RpcError) -> Option<Self> {
        if err.code.is_none() && err.message.is_none() {
            return None;
        }
        Some(Self {
            rpc_code: err.code,
            provider_code: None,
            message: err.message.clone(),
            reset_at: None,
        })
    }
}

/// Next step returned by `finalize_prompt_turn_or_next`: either the turn loop
/// finished (`Done`) or another queued follow-up was atomically dequeued (`RunNextQueued`).
pub(in crate::acp) enum TurnFinishStep {
    Done(AcpReply),
    RunNextQueued {
        next_user_text: String,
        acp_session_id: String,
        thread_harness: String,
        needs_recovery: bool,
    },
}

/// Returns true when a tool status is already terminal (matching
/// `normalizeToolStatus` in `src/lib/acp-desk.ts`).
pub(in crate::acp) fn is_terminal_tool_status(raw: &str) -> bool {
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "completed"
            | "succeeded"
            | "done"
            | "ok"
            | "failed"
            | "error"
            | "declined"
            | "denied"
            | "rejected"
            | "stopped"
            | "cancelled"
            | "canceled"
            | "interrupted"
    )
}

/// Result of merging one `tool_call` or partial `tool_call_update` patch into
/// `thread.tools` without clobbering existing `title`, `name`/`category`, or
/// terminal `status`.
pub(in crate::acp) struct MergedToolRow {
    pub(in crate::acp) id: String,
    pub(in crate::acp) name: String,
    pub(in crate::acp) category: String,
    pub(in crate::acp) title: String,
    pub(in crate::acp) status: String,
    pub(in crate::acp) target: String,
    pub(in crate::acp) diff: String,
    pub(in crate::acp) sha: String,
    pub(in crate::acp) turn_index: u32,
}

pub(in crate::acp) fn merge_tool_call_update(
    tools: &mut Vec<ToolRow>,
    update: &Value,
    cwd: &Path,
    turn_index: u32,
) -> MergedToolRow {
    let normalized_id =
        normalize_explicit_tool_id(update.get("toolCallId").and_then(Value::as_str))
            .unwrap_or_else(|| TOOL_ID_FALLBACK.to_string());
    let raw_kind = update
        .get("kind")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let raw_title = update
        .get("title")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let raw_status = update
        .get("status")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let target = tool_target(update, cwd);
    let diff = tool_diff(update, cwd);
    let sha = tool_sha(update);

    if let Some(existing) = tools.iter_mut().find(|tool| tool.id == normalized_id) {
        if let Some(kind) = raw_kind {
            existing.name = clip(kind, 40);
            existing.category = classify_tool_category(kind).to_string();
        }
        if let Some(title) = raw_title {
            existing.title = clip(title, 80);
        }
        if let Some(status) = raw_status
            && (!is_terminal_tool_status(&existing.status) || is_terminal_tool_status(status)) {
                existing.status = status.to_string();
            }
        if !target.is_empty() {
            existing.target = target;
        }
        if !diff.is_empty() {
            existing.diff = diff;
        }
        if !sha.is_empty() {
            existing.sha = sha;
        }
        MergedToolRow {
            id: existing.id.clone(),
            name: existing.name.clone(),
            category: existing.category.clone(),
            title: existing.title.clone(),
            status: existing.status.clone(),
            target: existing.target.clone(),
            diff: existing.diff.clone(),
            sha: existing.sha.clone(),
            turn_index: existing.turn_index,
        }
    } else {
        let name = raw_kind.or(raw_title).unwrap_or("tool");
        let category = classify_tool_category(name);
        let title = raw_title.unwrap_or(name);
        let status = raw_status.unwrap_or("running");
        let row = ToolRow {
            id: normalized_id,
            name: clip(name, 40),
            category: category.to_string(),
            title: clip(title, 80),
            status: status.to_string(),
            target,
            diff,
            sha,
            turn_index,
        };
        let merged = MergedToolRow {
            id: row.id.clone(),
            name: row.name.clone(),
            category: row.category.clone(),
            title: row.title.clone(),
            status: row.status.clone(),
            target: row.target.clone(),
            diff: row.diff.clone(),
            sha: row.sha.clone(),
            turn_index: row.turn_index,
        };
        tools.push(row);
        merged
    }
}

/// Settle every non-terminal tool row (and non-`"opened"` file/edited_file
/// rows) on `thread` to `"completed"` (when `succeeded == true`) or
/// `"cancelled"` (otherwise) and return the Channel-1 `nous://acp` payloads to
/// emit so the live UI updates immediately.
pub(in crate::acp) fn settle_open_tools(thread: &mut Thread, succeeded: bool) -> Vec<Value> {
    let target_status = if succeeded { "completed" } else { "cancelled" };
    for file in &mut thread.files {
        if !file.status.eq_ignore_ascii_case("opened") && !is_terminal_tool_status(&file.status) {
            file.status = target_status.to_string();
        }
    }
    for file in &mut thread.edited_files {
        if !is_terminal_tool_status(&file.status) {
            file.status = target_status.to_string();
        }
    }
    let known_file_paths: HashSet<&str> = thread
        .files
        .iter()
        .map(|f| f.path.as_str())
        .chain(thread.edited_files.iter().map(|f| f.path.as_str()))
        .collect();
    let mut payloads = Vec::new();
    for tool in &mut thread.tools {
        if !is_terminal_tool_status(&tool.status) {
            tool.status = target_status.to_string();
            let path_val = if !tool.target.is_empty() && known_file_paths.contains(tool.target.as_str()) {
                Value::String(tool.target.clone())
            } else {
                Value::Null
            };
            payloads.push(json!({
                "executionId": thread.execution_id,
                "kind": "tool",
                "toolId": tool.id,
                "toolName": tool.name,
                "toolCategory": tool.category,
                "title": tool.title,
                "status": tool.status,
                "target": tool.target,
                "path": path_val,
                "opened": tool.category == "read",
                "diff": tool.diff,
                "sha": tool.sha,
                "turnIndex": tool.turn_index,
            }));
        }
    }
    payloads
}

/// Settle `thinking_active` on a thread and accumulate elapsed thinking ms.
pub(in crate::acp) fn settle_thread_thinking(thread: &mut Thread) {
    if thread.thinking_active {
        if let Some(started) = thread.thinking_started_at.take() {
            thread.thinking_ms = thread
                .thinking_ms
                .saturating_add(started.elapsed().as_millis() as u64);
        }
        thread.thinking_active = false;
    }
}

impl AcpRuntime {
    /// Finalize a managed turn: settle thinking & open tool rows, isolate late
    /// updates, emit settled tools and optional Channel-1 error banner, persist
    /// index, record durable fact, and either atomically dequeue the next
    /// queued follow-up prompt (US-23 / G5) or complete the turn loop and notify
    /// any waiting `interrupt()` callers.
    #[allow(clippy::too_many_arguments)]
    pub(in crate::acp) fn finalize_prompt_turn_or_next(
        &self,
        execution_id: &str,
        thread_harness: &str,
        result: &Result<Value, RpcError>,
        error_detail: Option<&TurnErrorDetail>,
        pending_stop: Option<&str>,
        is_user_stop: bool,
    ) -> TurnFinishStep {
        let (status, outcome, activity, record_reason_code, tools_succeeded) = match result {
            Ok(value) => {
                let stop = value
                    .get("stopReason")
                    .and_then(|item| item.as_str())
                    .or(pending_stop)
                    .unwrap_or("end_turn");
                if stop == "cancelled" {
                    ("interrupted", "cancelled", "turn_cancelled", None, false)
                } else {
                    ("waiting", "succeeded", "turn_completed", None, true)
                }
            }
            Err(err)
                if err.reason == REASON_TURN_IDLE_TIMEOUT
                    || err.reason == REASON_TURN_MAX_DURATION_EXCEEDED =>
            {
                (
                    "interrupted",
                    "cancelled",
                    "turn_cancelled",
                    Some("timeout"),
                    false,
                )
            }
            Err(err) if err.reason == REASON_HARNESS_KILLED_AFTER_CANCEL => (
                "interrupted",
                "cancelled",
                "turn_cancelled",
                Some(if is_user_stop {
                    "harness_unavailable"
                } else {
                    "timeout"
                }),
                false,
            ),
            Err(err) if err.reason == "rate_limit" => {
                ("done", "failed", "turn_completed", Some("rate_limit"), false)
            }
            Err(err) if err.reason == "auth_required" => (
                "done",
                "failed",
                "turn_completed",
                Some("auth_required"),
                false,
            ),
            Err(_) => ("done", "failed", "turn_completed", None, false),
        };

        struct DequeuedFollowup {
            next_user_text: String,
            acp_session_id: String,
            thread_harness: String,
            needs_recovery: bool,
            remaining_count: usize,
            remaining_previews: Vec<String>,
        }

        let (bytes, settled_tools, waiters, idle_timeout_secs, next_queued, queue_cleared) = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return TurnFinishStep::Done(AcpReply::failure(HOST_STATE_POISONED));
            };
            let now = rt.turn_clock.now();
            let idle_timeout_secs = rt.turn_watchdog_config.idle_timeout.as_secs();
            if matches!(result, Err(err) if err.reason == "auth_required")
                && rt.meta.harness == thread_harness
            {
                rt.meta.reason = Some("auth_required".into());
                if let Err(err) = result {
                    rt.meta.error_code = err.code;
                    rt.meta.error_message = err.message.clone();
                }
            } else if result.is_ok()
                && rt.meta.harness == thread_harness
                && rt.meta.reason.as_deref() == Some("auth_required")
            {
                rt.meta.reason = None;
                rt.meta.error_code = None;
                rt.meta.error_message = None;
            }
            let rt = &mut *rt;
            let thread_snapshot_idx = rt
                .threads
                .iter()
                .position(|thread| thread.execution_id == execution_id);
            let (bytes, settled_tools) = if let Some(idx) = thread_snapshot_idx {
                let thread = &mut rt.threads[idx];
                thread.status = status.into();
                settle_thread_thinking(thread);
                let settled = settle_open_tools(thread, tools_succeeded);
                (thread.agent_bytes, settled)
            } else {
                (0, Vec::new())
            };

            let ts = rt
                .turn_states
                .entry(execution_id.to_string())
                .or_default();
            ts.accepting_updates = false;
            ts.suppress_recovery_updates = false;
            ts.agy_evidence.clear();
            if let Some(idx) = thread_snapshot_idx {
                record_closed_turn_ids(ts, &rt.threads[idx]);
            }

            let cancel_pending = ts
                .active
                .as_ref()
                .is_some_and(|a| a.cancel_requested.is_some());
            let can_dequeue = status == "waiting" && !cancel_pending && thread_snapshot_idx.is_some();

            if can_dequeue {
                if let Some(next_user_text) = ts.queued_followups.pop_front() {
                    let remaining_count = ts.queued_followups.len();
                    let remaining_previews = queued_message_previews(&ts.queued_followups);
                    ts.generation = ts.generation.saturating_add(1);
                    ts.accepting_updates = true;
                    ts.active = Some(ActivePromptControl::new(now));
                    let needs_recovery = ts.needs_session_recovery;
                    let idx = thread_snapshot_idx.unwrap();
                    let thread = &mut rt.threads[idx];
                    thread.queued_prompts = remaining_count;
                    thread.status = "running".into();
                    thread.pending_stop_reason = None;
                    thread.watchdog_tripped = false;
                    thread.unconsumed_user_prompt = None;
                    thread.consumed_prompt_message_id = None;
                    let dequeued = DequeuedFollowup {
                        next_user_text,
                        acp_session_id: thread.acp_session_id.clone(),
                        thread_harness: thread.harness.clone(),
                        needs_recovery,
                        remaining_count,
                        remaining_previews,
                    };
                    (
                        bytes,
                        settled_tools,
                        Vec::new(),
                        idle_timeout_secs,
                        Some(dequeued),
                        false,
                    )
                } else {
                    let w = ts.active.take().map(|a| a.waiters).unwrap_or_default();
                    (bytes, settled_tools, w, idle_timeout_secs, None, false)
                }
            } else {
                let had_queued = !ts.queued_followups.is_empty();
                ts.queued_followups.clear();
                let w = ts.active.take().map(|a| a.waiters).unwrap_or_default();
                if let Some(idx) = thread_snapshot_idx {
                    rt.threads[idx].queued_prompts = 0;
                }
                (bytes, settled_tools, w, idle_timeout_secs, None, had_queued)
            }
        };

        for payload in settled_tools {
            self.emit(payload);
        }
        self.persist_thread_index_row(execution_id);

        let record_status = if status == "waiting" {
            "completed"
        } else if status == "interrupted" {
            "cancelled"
        } else {
            status
        };
        let mut record_body = json!({
            "label": if activity == "turn_cancelled" { "Turn cancelled" } else { "Agent reply" },
            "status": record_status,
            "outcome": outcome,
            "byteCount": bytes,
            "harness": thread_harness,
        });
        if let (Some(code), Some(obj)) = (record_reason_code, record_body.as_object_mut()) {
            obj.insert("reasonCode".into(), json!(code));
        }
        self.record(execution_id, activity, record_body);

        let fallback_detail = match result {
            Err(err) if error_detail.is_none() => TurnErrorDetail::from_rpc_error(err),
            _ => None,
        };
        let effective_detail = error_detail.or(fallback_detail.as_ref());

        if let Err(err) = result
            && (matches!(
                err.reason.as_str(),
                "rate_limit" | "provider_error" | "harness_error"
            ) || effective_detail.is_some())
        {
            let mut err_payload = json!({
                "executionId": execution_id,
                "kind": "error",
                "reason": err.reason,
                "harness": thread_harness,
                "status": status,
            });
            if let Some(obj) = err_payload.as_object_mut()
                && let Some(detail) = effective_detail
            {
                if let Some(code) = detail.rpc_code {
                    obj.insert("code".into(), json!(code));
                }
                if let Some(ref pcode) = detail.provider_code {
                    obj.insert("providerCode".into(), json!(pcode));
                }
                if let Some(ref msg) = detail.message {
                    obj.insert("message".into(), json!(msg));
                }
                if let Some(ref reset_at) = detail.reset_at {
                    obj.insert("resetAt".into(), json!(reset_at));
                }
            }
            self.emit(err_payload);
        }

        if let Some(next) = next_queued {
            self.emit(json!({
                "executionId": execution_id,
                "kind": "queue",
                "queuedPrompts": next.remaining_count,
                "queuedMessages": next.remaining_previews,
                "status": "running",
            }));
            return TurnFinishStep::RunNextQueued {
                next_user_text: next.next_user_text,
                acp_session_id: next.acp_session_id,
                thread_harness: next.thread_harness,
                needs_recovery: next.needs_recovery,
            };
        }

        if queue_cleared {
            self.emit(json!({
                "executionId": execution_id,
                "kind": "queue",
                "queuedPrompts": 0,
                "queuedMessages": [],
                "status": status,
            }));
        }
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": status,
        }));

        let final_reply = match result {
            Ok(_) => AcpReply::success(Some(execution_id.to_string()), thread_harness, status),
            Err(err) => {
                let mut reply = AcpReply::failure_for_thread(
                    execution_id.to_string(),
                    thread_harness,
                    status,
                    &err.reason,
                );
                if err.reason == REASON_TURN_IDLE_TIMEOUT {
                    reply = reply.with_idle_timeout_secs(idle_timeout_secs);
                }
                if let Some(detail) = effective_detail {
                    reply = reply
                        .with_error_detail(detail.rpc_code, detail.message.clone())
                        .with_reset_at(detail.reset_at.clone());
                }
                reply
            }
        };
        for tx in waiters {
            let _ = tx.send(final_reply.clone());
        }
        TurnFinishStep::Done(final_reply)
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(in crate::acp) fn finalize_prompt_turn(
        &self,
        execution_id: &str,
        thread_harness: &str,
        result: &Result<Value, String>,
        pending_stop: Option<&str>,
        is_user_stop: bool,
    ) -> AcpReply {
        let mapped = match result {
            Ok(v) => Ok(v.clone()),
            Err(reason) => Err(RpcError::reason_only(reason.clone())),
        };
        match self.finalize_prompt_turn_or_next(
            execution_id,
            thread_harness,
            &mapped,
            None,
            pending_stop,
            is_user_stop,
        ) {
            TurnFinishStep::Done(reply) => reply,
            TurnFinishStep::RunNextQueued { .. } => {
                AcpReply::success(Some(execution_id.to_string()), thread_harness, "running")
            }
        }
    }

    /// Finalize early-exit turn paths (such as grok permission watchdog or
    /// declined fallback confirmation) so open tool rows settle, late updates
    /// are isolated, queued follow-ups are cleared, and any waiting
    /// `interrupt()` callers unblock cleanly.
    pub(in crate::acp) fn finalize_early_turn_exit(
        &self,
        execution_id: &str,
        final_status: &str,
        reply: AcpReply,
    ) -> AcpReply {
        let (settled_tools, waiters, queue_cleared) = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            let settled_tools = if let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|t| t.execution_id == execution_id)
            {
                thread.status = final_status.into();
                thread.queued_prompts = 0;
                settle_thread_thinking(thread);
                settle_open_tools(thread, false)
            } else {
                Vec::new()
            };
            let rt = &mut *rt;
            let idx = rt
                .threads
                .iter()
                .position(|t| t.execution_id == execution_id);
            let (waiters, had_queued) = {
                let ts = rt
                    .turn_states
                    .entry(execution_id.to_string())
                    .or_default();
                ts.accepting_updates = false;
                ts.suppress_recovery_updates = false;
                ts.agy_evidence.clear();
                let had_queued = !ts.queued_followups.is_empty();
                ts.queued_followups.clear();
                let w = ts.active.take().map(|a| a.waiters).unwrap_or_default();
                if let Some(i) = idx {
                    record_closed_turn_ids(ts, &rt.threads[i]);
                }
                (w, had_queued)
            };
            (settled_tools, waiters, had_queued)
        };
        for payload in settled_tools {
            self.emit(payload);
        }
        if queue_cleared {
            self.emit(json!({
                "executionId": execution_id,
                "kind": "queue",
                "queuedPrompts": 0,
                "queuedMessages": [],
                "status": final_status,
            }));
        }
        for tx in waiters {
            let _ = tx.send(reply.clone());
        }
        reply
    }
}
