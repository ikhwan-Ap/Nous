// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Idle/no-progress turn watchdog, bounded cancel-then-kill recovery, tool-row
//! settlement, and stale-update isolation for ACP `session/prompt` turns.
//!
//! Design summary:
//! - Replaces the fixed 600 s wall-clock cap on `session/prompt` with an
//!   inactivity watchdog defaulting to 15 minutes (`DEFAULT_TURN_IDLE_TIMEOUT`,
//!   matching T3 Code's `AntigravityAdapterV2` prompt inactivity bound).
//! - Any inbound `session/update` for the active turn and any
//!   `session/request_permission` (plus the entire duration a permission prompt
//!   is pending for the user) resets/pauses the idle timer.
//! - An optional overall ceiling (`max_turn_duration`) is supported and
//!   defaults to OFF (`None`).
//! - On idle timeout or operator Stop (`interrupt`), sends `session/cancel`
//!   (queuing it until after the `session/prompt` JSON-RPC line has been
//!   written if a cancel races with write), waits up to 15 s
//!   (`DEFAULT_CANCEL_WAIT_TIMEOUT`) for the prompt RPC to resolve, and if
//!   ignored kills/reaps the child via `stop_child` and marks existing threads
//!   for clean session recovery (`ensure` + `session/load` with `session/new`
//!   fallback) on the next prompt.
//! - At turn end for every outcome, settles all non-terminal tool rows
//!   (`"completed"` on success, `"cancelled"` otherwise), emits the settled
//!   rows, and isolates late updates from ended turns so they cannot leak into
//!   subsequent turns.

use super::integrations::antigravity::turn_outcome::{AgyTurnEvidence, AgyTurnFailure};
use super::protocol::{
    classify_tool_category, clip, extract_message_id, parse_jsonrpc_error, tool_diff, tool_sha,
    tool_target, RpcError,
};
use super::provider_env::is_third_party_agy_model_id;
use super::resume::merge_resumed_config_options;
use super::{
    agy_missing_non_claude_default, initial_model_for_harness, parse_session_config_options,
    AcpReply, AcpRuntime, ConfigOptionDto, RuntimeState, Thread, ToolRow, HOST_STATE_POISONED,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Default no-progress inactivity bound for `session/prompt` turns (15 minutes).
pub const DEFAULT_TURN_IDLE_TIMEOUT: Duration = Duration::from_secs(15 * 60);

/// Default bounded grace wait after sending `session/cancel` before killing an
/// unresponsive child process (15 seconds).
pub const DEFAULT_CANCEL_WAIT_TIMEOUT: Duration = Duration::from_secs(15);

/// Default watchdog poll tick for checking idle/cancel deadlines and pending
/// permission pauses.
pub const DEFAULT_WATCHDOG_POLL_INTERVAL: Duration = Duration::from_millis(200);

/// Reason code emitted when a turn goes silent past the idle bound and the
/// harness honors `session/cancel`.
pub const REASON_TURN_IDLE_TIMEOUT: &str = "turn_idle_timeout";

/// Reason code emitted when a harness ignores `session/cancel` past the cancel
/// wait bound and its process is killed and reaped.
pub const REASON_HARNESS_KILLED_AFTER_CANCEL: &str = "harness_killed_after_cancel";

/// Reason code emitted when an explicitly configured optional overall turn
/// ceiling (`max_turn_duration`) expires and the harness honors `session/cancel`.
pub const REASON_TURN_MAX_DURATION_EXCEEDED: &str = "turn_max_duration_exceeded";

/// Maximum bounded IDs retained per thread for stale-update suppression.
pub(in crate::acp) const MAX_CLOSED_TURN_IDS: usize = 512;

/// Maximum client-side follow-up prompts queued per thread while a turn runs (US-23 / G5).
pub const MAX_QUEUED_FOLLOWUPS: usize = 8;

/// Maximum characters surfaced per queued follow-up preview in `ThreadSnapshot` / IPC.
const QUEUED_PREVIEW_CHARS: usize = 200;

/// Maximum characters preserved for a normalized ACP `toolCallId` (matching
/// `messageId` and frontend `optionalId`, accommodating 92-char `agy` IDs).
pub(in crate::acp) const TOOL_ID_LIMIT: usize = 160;

/// Display fallback used only when a tool frame omits `toolCallId`. Never
/// recorded in or checked against `closed_tool_ids`.
const TOOL_ID_FALLBACK: &str = "tool";

/// Overrun threshold above which a single real-clock watchdog poll slice is
/// treated as host OS sleep/wake (e.g. Windows Modern Standby QPC advance)
/// rather than agent silence.
pub const HOST_SLEEP_OVERRUN_TOLERANCE: Duration = Duration::from_secs(30);

/// Monotonic clock abstraction for `session/prompt` idle & cancel timing so
/// unit tests can simulate multi-hundred-second turns deterministically.
pub trait TurnClock: Send + Sync {
    fn now(&self) -> Duration;

    /// True for clocks backed by host time where a single short `recv_timeout`
    /// slice overrunning by `> HOST_SLEEP_OVERRUN_TOLERANCE` indicates OS
    /// suspend/wake rather than agent silence. Synthetic test clocks default to
    /// `false` so simulated clock jumps stay deterministic.
    fn guards_host_sleep_overrun(&self) -> bool {
        false
    }
}

/// Real monotonic clock backed by `std::time::Instant`.
pub struct SystemTurnClock {
    origin: Instant,
}

impl SystemTurnClock {
    pub fn new() -> Self {
        Self {
            origin: Instant::now(),
        }
    }
}

impl Default for SystemTurnClock {
    fn default() -> Self {
        Self::new()
    }
}

impl TurnClock for SystemTurnClock {
    fn now(&self) -> Duration {
        self.origin.elapsed()
    }

    fn guards_host_sleep_overrun(&self) -> bool {
        true
    }
}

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

/// Bounded FIFO ring backed by a `HashSet` + `VecDeque` that evicts the oldest
/// entries once `capacity` is reached so recent cancelled turns always stay
/// isolated.
#[derive(Default)]
pub(in crate::acp) struct BoundedIdRing {
    set: HashSet<String>,
    order: VecDeque<String>,
}

impl BoundedIdRing {
    pub(in crate::acp) fn insert(&mut self, id: String, capacity: usize) {
        if capacity == 0 || self.set.contains(&id) {
            return;
        }
        while self.set.len() >= capacity {
            if let Some(oldest) = self.order.pop_front() {
                self.set.remove(&oldest);
            } else {
                break;
            }
        }
        self.order.push_back(id.clone());
        self.set.insert(id);
    }

    pub(in crate::acp) fn contains(&self, id: &str) -> bool {
        self.set.contains(id)
    }

    pub(in crate::acp) fn clear(&mut self) {
        self.set.clear();
        self.order.clear();
    }

    #[cfg(test)]
    pub(in crate::acp) fn len(&self) -> usize {
        self.set.len()
    }
}

/// Watchdog timing configuration for `session/prompt` turns.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TurnWatchdogConfig {
    /// Maximum silence with no `session/update` and no pending permission before
    /// cancelling the turn. Defaults to 15 minutes (`DEFAULT_TURN_IDLE_TIMEOUT`).
    pub idle_timeout: Duration,
    /// Maximum wait after sending `session/cancel` before killing the child
    /// process. Defaults to 15 seconds (`DEFAULT_CANCEL_WAIT_TIMEOUT`).
    pub cancel_wait_timeout: Duration,
    /// Optional overall turn wall-clock ceiling. Defaults to `None` (OFF) so
    /// active turns are never cut by a fixed 10-minute wall-clock cap.
    pub max_turn_duration: Option<Duration>,
    /// Sleep slice used inside the `recv_timeout` watchdog loop.
    pub poll_interval: Duration,
}

impl Default for TurnWatchdogConfig {
    fn default() -> Self {
        Self {
            idle_timeout: DEFAULT_TURN_IDLE_TIMEOUT,
            cancel_wait_timeout: DEFAULT_CANCEL_WAIT_TIMEOUT,
            max_turn_duration: None,
            poll_interval: DEFAULT_WATCHDOG_POLL_INTERVAL,
        }
    }
}

impl TurnWatchdogConfig {
    /// Build production defaults with optional env overrides
    /// (`NOUS_TURN_IDLE_TIMEOUT_SECS`, `NOUS_TURN_MAX_DURATION_SECS`).
    /// Under `#[cfg(test)]`, ignores host environment variables for determinism.
    pub fn from_env() -> Self {
        #[allow(unused_mut)]
        let mut cfg = Self::default();
        #[cfg(not(test))]
        {
            if let Ok(raw) = std::env::var("NOUS_TURN_IDLE_TIMEOUT_SECS")
                && let Ok(secs) = raw.trim().parse::<u64>()
                    && secs >= 1 {
                        cfg.idle_timeout = Duration::from_secs(secs);
                    }
            if let Ok(raw) = std::env::var("NOUS_TURN_MAX_DURATION_SECS")
                && let Ok(secs) = raw.trim().parse::<u64>()
                    && secs >= 1 {
                        cfg.max_turn_duration = Some(Duration::from_secs(secs));
                    }
        }
        cfg
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::acp) enum CancelReason {
    UserInterrupt,
    IdleTimeout,
    MaxDurationCeiling,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::acp) enum PromptStage {
    /// Preparing prompt blocks / K5 context / session recovery before writing
    /// `session/prompt`.
    Preparing,
    /// RPC id allocated; writing `session/prompt` line to child stdin.
    WritingPrompt,
    /// `session/prompt` line written; awaiting response under idle watchdog.
    AwaitingResponse,
    /// `session/cancel` sent; awaiting bounded RPC resolution before kill.
    Cancelling {
        reason: CancelReason,
        started_at: Duration,
    },
}

pub(in crate::acp) struct ActivePromptControl {
    pub(in crate::acp) stage: PromptStage,
    pub(in crate::acp) prompt_written: bool,
    pub(in crate::acp) turn_started_at: Duration,
    pub(in crate::acp) last_activity_at: Duration,
    pub(in crate::acp) cancel_requested: Option<CancelReason>,
    pub(in crate::acp) cancel_sent: bool,
    pub(in crate::acp) waiters: Vec<Sender<AcpReply>>,
}

impl ActivePromptControl {
    fn new(now: Duration) -> Self {
        Self {
            stage: PromptStage::Preparing,
            prompt_written: false,
            turn_started_at: now,
            last_activity_at: now,
            cancel_requested: None,
            cancel_sent: false,
            waiters: Vec::new(),
        }
    }
}

#[derive(Default)]
pub(in crate::acp) struct ThreadTurnState {
    pub(in crate::acp) generation: u64,
    pub(in crate::acp) accepting_updates: bool,
    /// Suppresses replay updates during warm session recovery (`session/load`
    /// after a child kill) so in-RAM transcript history is not duplicated.
    pub(in crate::acp) suppress_recovery_updates: bool,
    pub(in crate::acp) active: Option<ActivePromptControl>,
    /// True after a child process was killed/crashed so the next prompt restarts
    /// the child and reattaches (`session/resume` or `session/load`, falling back
    /// to `session/new`).
    pub(in crate::acp) needs_session_recovery: bool,
    /// True when the native session history is irreparably broken (e.g.
    /// `INVALID_THINKING_SIGNATURE`) so recovery must open a fresh `session/new`.
    pub(in crate::acp) force_new_session_on_recovery: bool,
    /// Bounded per-turn `agy` error evidence collected during `apply_update` (US-23 / G1).
    pub(in crate::acp) agy_evidence: AgyTurnEvidence,
    /// Client-side FIFO queue of follow-up user prompts received while a turn runs (US-23 / G5).
    pub(in crate::acp) queued_followups: VecDeque<String>,
    /// Bounded tool IDs from prior closed turns to reject late stale updates.
    pub(in crate::acp) closed_tool_ids: BoundedIdRing,
    /// Bounded message IDs from prior closed turns to reject late stale chunks.
    pub(in crate::acp) closed_message_ids: BoundedIdRing,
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

/// Outcome of a single `run_prompt_with_watchdog` invocation.
pub(in crate::acp) enum PromptOutcome {
    Completed(Value),
    UserCancelled,
    IdleTimeoutCancelled,
    MaxDurationCancelled,
    KilledAfterCancel { cause: CancelReason },
    RpcError(RpcError),
    Poisoned,
}

impl PromptOutcome {
    pub(in crate::acp) fn is_user_stop(&self) -> bool {
        matches!(
            self,
            Self::UserCancelled
                | Self::KilledAfterCancel {
                    cause: CancelReason::UserInterrupt
                }
        )
    }

    pub(in crate::acp) fn into_result(self) -> Result<Value, RpcError> {
        match self {
            Self::Completed(val) => Ok(val),
            Self::UserCancelled => Ok(json!({ "stopReason": "cancelled" })),
            Self::IdleTimeoutCancelled => Err(RpcError::reason_only(REASON_TURN_IDLE_TIMEOUT)),
            Self::MaxDurationCancelled => {
                Err(RpcError::reason_only(REASON_TURN_MAX_DURATION_EXCEEDED))
            }
            Self::KilledAfterCancel { .. } => {
                Err(RpcError::reason_only(REASON_HARNESS_KILLED_AFTER_CANCEL))
            }
            Self::RpcError(err) => Err(err),
            Self::Poisoned => Err(RpcError::reason_only(HOST_STATE_POISONED)),
        }
    }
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

fn record_closed_turn_ids(ts: &mut ThreadTurnState, thread: &Thread) {
    for tool in &thread.tools {
        if let Some(norm_id) = normalize_explicit_tool_id(Some(&tool.id))
            && norm_id != TOOL_ID_FALLBACK {
                ts.closed_tool_ids.insert(norm_id, MAX_CLOSED_TURN_IDS);
            }
    }
    for msg in &thread.messages {
        if let Some(ref mid) = msg.message_id {
            ts.closed_message_ids
                .insert(mid.clone(), MAX_CLOSED_TURN_IDS);
        }
    }
}

/// Called inside `protocol.rs::on_line` immediately when a JSON-RPC response
/// removes `rpc_id` from `rt.pending` — on the single-threaded stdout reader —
/// so any late `session/update` immediately following the `session/prompt`
/// response on stdout is rejected deterministically before `prompt()` wakes up.
pub(in crate::acp) fn close_accepting_updates_for_rpc_in_rt(rt: &mut RuntimeState, rpc_id: i64) {
    let exec_id = rt
        .threads
        .iter()
        .find(|thread| thread.active_prompt_rpc_id == Some(rpc_id))
        .map(|thread| thread.execution_id.clone());
    if let Some(execution_id) = exec_id
        && let Some(ts) = rt.turn_states.get_mut(&execution_id) {
            ts.accepting_updates = false;
        }
}

/// Refresh a thread's active-turn `last_activity_at` timestamp using `rt.turn_clock`.
pub(in crate::acp) fn touch_turn_activity_in_rt(rt: &mut RuntimeState, execution_id: &str) {
    let now = rt.turn_clock.now();
    if let Some(ts) = rt.turn_states.get_mut(execution_id)
        && let Some(ref mut active) = ts.active {
            active.last_activity_at = now;
        }
}

/// Returns true if an inbound `session/request_permission` belongs to a turn that
/// is already cancelling or closed and should be answered `cancelled`
/// immediately rather than shown to the operator.
pub(in crate::acp) fn should_reject_permission_for_inactive_turn(
    rt: &RuntimeState,
    execution_id: &str,
) -> bool {
    let Some(ts) = rt.turn_states.get(execution_id) else {
        return false;
    };
    if !ts.accepting_updates {
        return true;
    }
    if let Some(ref active) = ts.active {
        return active.cancel_requested.is_some()
            || matches!(active.stage, PromptStage::Cancelling { .. });
    }
    false
}

/// Gate and activity-touch helper for `apply_update`. Returns `true` if the
/// update should be applied, or `false` if it is a late/stale update from an
/// ended/cancelled turn (or suppressed during warm recovery) and must be dropped.
pub(in crate::acp) fn allow_and_touch_session_update(
    rt: &mut RuntimeState,
    execution_id: &str,
    loading_session: bool,
    kind: &str,
    update: &Value,
) -> bool {
    let now = rt.turn_clock.now();
    let Some(ts) = rt.turn_states.get_mut(execution_id) else {
        // Thread has not started a managed prompt turn yet (e.g. direct unit
        // tests pushing a synthetic `Thread` and calling `apply_update`).
        return true;
    };
    let is_session_meta = matches!(
        kind,
        "config_option_update" | "current_mode_update" | "session_info_update"
    );
    if ts.suppress_recovery_updates && !is_session_meta {
        return false;
    }
    if loading_session {
        return true;
    }
    if !is_session_meta {
        if !ts.accepting_updates {
            return false;
        }
        if matches!(kind, "tool_call" | "tool_call_update") {
            if let Some(norm_id) =
                normalize_explicit_tool_id(update.get("toolCallId").and_then(Value::as_str))
                && norm_id != TOOL_ID_FALLBACK && ts.closed_tool_ids.contains(&norm_id) {
                    return false;
                }
        } else if matches!(
            kind,
            "agent_message_chunk" | "agent_thought_chunk" | "user_message_chunk"
        )
            && let Some(mid) = extract_message_id(update)
                && ts.closed_message_ids.contains(&mid) {
                    return false;
                }
    }
    if ts.accepting_updates
        && let Some(ref mut active) = ts.active {
            active.last_activity_at = now;
        }
    true
}

/// Mark all live threads in `rt.threads` for clean session recovery on their
/// next prompt (called when the shared child is killed or exits unexpectedly).
pub(in crate::acp) fn mark_all_threads_for_session_recovery_in_rt(rt: &mut RuntimeState) {
    let exec_ids: Vec<String> = rt
        .threads
        .iter()
        .map(|t| t.execution_id.clone())
        .collect();
    for exec_id in exec_ids {
        let entry = rt
            .turn_states
            .entry(exec_id)
            .or_insert_with(|| ThreadTurnState {
                accepting_updates: true,
                ..ThreadTurnState::default()
            });
        entry.needs_session_recovery = true;
    }
}

/// Begin a managed prompt turn inside `RuntimeState` (under `runtime` lock).
pub(in crate::acp) fn begin_prompt_turn_in_rt(rt: &mut RuntimeState, execution_id: &str) -> bool {
    let now = rt.turn_clock.now();
    let entry = rt.turn_states.entry(execution_id.to_string()).or_default();
    let needs_recovery = entry.needs_session_recovery;
    entry.generation = entry.generation.saturating_add(1);
    entry.accepting_updates = true;
    entry.suppress_recovery_updates = false;
    entry.agy_evidence.clear();
    entry.active = Some(ActivePromptControl::new(now));
    needs_recovery
}

/// RAII safety guard ensuring `ThreadTurnState::active` is always cleaned up and
/// any `interrupt()` waiters are released if `prompt()` exits unexpectedly.
pub(in crate::acp) struct ActiveTurnGuard<'a> {
    runtime: &'a AcpRuntime,
    execution_id: String,
    armed: bool,
}

impl<'a> ActiveTurnGuard<'a> {
    pub(in crate::acp) fn new(runtime: &'a AcpRuntime, execution_id: &str) -> Self {
        Self {
            runtime,
            execution_id: execution_id.to_string(),
            armed: true,
        }
    }

    pub(in crate::acp) fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for ActiveTurnGuard<'_> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let waiters = if let Ok(mut rt) = self.runtime.shared.lock_runtime() {
            if let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|t| t.execution_id == self.execution_id)
            {
                thread.queued_prompts = 0;
                thread.loading_session = false;
            }
            if let Some(ts) = rt.turn_states.get_mut(&self.execution_id) {
                ts.accepting_updates = false;
                ts.suppress_recovery_updates = false;
                ts.agy_evidence.clear();
                ts.queued_followups.clear();
                ts.active.take().map(|a| a.waiters).unwrap_or_default()
            } else {
                Vec::new()
            }
        } else {
            Vec::new()
        };
        let fallback = AcpReply::failure(HOST_STATE_POISONED);
        for tx in waiters {
            let _ = tx.send(fallback.clone());
        }
    }
}

impl AcpRuntime {
    pub fn set_turn_watchdog_config(&self, config: TurnWatchdogConfig) {
        if self.shared.is_poisoned() {
            return;
        }
        if let Ok(mut rt) = self.shared.lock_runtime() {
            rt.turn_watchdog_config = config;
        }
    }

    pub fn turn_watchdog_config(&self) -> TurnWatchdogConfig {
        if self.shared.is_poisoned() {
            return TurnWatchdogConfig::default();
        }
        self.shared
            .lock_runtime()
            .map(|rt| rt.turn_watchdog_config)
            .unwrap_or_default()
    }

    pub fn set_turn_clock(&self, clock: Arc<dyn TurnClock>) {
        if self.shared.is_poisoned() {
            return;
        }
        if let Ok(mut rt) = self.shared.lock_runtime() {
            rt.turn_clock = clock;
        }
    }

    pub(in crate::acp) fn clear_session_recovery_flag(&self, execution_id: &str) {
        if let Ok(mut rt) = self.shared.lock_runtime()
            && let Some(ts) = rt.turn_states.get_mut(execution_id) {
                ts.needs_session_recovery = false;
                ts.force_new_session_on_recovery = false;
                // Fresh `session/new` has its own session ID namespace, so
                // closed IDs from the replaced session cannot collide.
                ts.closed_tool_ids.clear();
                ts.closed_message_ids.clear();
            }
    }

    pub(in crate::acp) fn touch_turn_activity(&self, execution_id: &str) {
        if let Ok(mut rt) = self.shared.lock_runtime() {
            touch_turn_activity_in_rt(&mut rt, execution_id);
        }
    }

    pub(in crate::acp) fn has_pre_write_user_cancel(&self, execution_id: &str) -> bool {
        self.shared.lock_runtime().ok().is_some_and(|rt| {
            rt.turn_states
                .get(execution_id)
                .and_then(|ts| ts.active.as_ref())
                .is_some_and(|a| a.cancel_requested == Some(CancelReason::UserInterrupt))
        })
    }

    /// Kill an unresponsive child process using the existing `stop_child` /
    /// `reap_child` path and mark all threads sharing it for clean session
    /// recovery on their next prompt.
    pub(in crate::acp) fn kill_unresponsive_child_and_mark_recovery(&self) {
        if let Ok(mut rt) = self.shared.lock_runtime() {
            rt.meta.ready = false;
            rt.meta.reason = None;
            mark_all_threads_for_session_recovery_in_rt(&mut rt);
        }
        let _ = self.stop_child(Duration::from_secs(2));
    }

    fn load_session_for_recovery(
        self: &Arc<Self>,
        execution_id: &str,
        thread_harness: &str,
        current_session_id: &str,
        cwd: &std::path::Path,
    ) -> Result<Value, RpcError> {
        let has_existing_messages = {
            let mut rt = self
                .shared
                .lock_runtime()
                .map_err(RpcError::reason_only)?;
            let has_msgs = rt
                .threads
                .iter()
                .find(|t| t.execution_id == execution_id)
                .is_some_and(|t| !t.messages.is_empty());
            if has_msgs {
                if let Some(ts) = rt.turn_states.get_mut(execution_id) {
                    ts.suppress_recovery_updates = true;
                }
            } else {
                if let Some(ts) = rt.turn_states.get_mut(execution_id) {
                    ts.suppress_recovery_updates = false;
                }
                if let Some(thread) = rt
                    .threads
                    .iter_mut()
                    .find(|t| t.execution_id == execution_id)
                {
                    thread.loading_session = true;
                }
            }
            has_msgs
        };

        let res = self.request(
            "session/load",
            json!({
                "sessionId": current_session_id,
                "cwd": cwd,
                "mcpServers": [],
            }),
            self.session_load_timeout_for(thread_harness),
        );

        let mut rt = self
            .shared
            .lock_runtime()
            .map_err(RpcError::reason_only)?;
        if let Some(ts) = rt.turn_states.get_mut(execution_id) {
            ts.suppress_recovery_updates = false;
        }
        if !has_existing_messages
            && let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|t| t.execution_id == execution_id)
        {
            thread.loading_session = false;
            if res.is_err() {
                thread.messages.clear();
                thread.agent_bytes = 0;
            }
        }
        res
    }

    /// Recover a thread's harness process & ACP session after a prior kill or
    /// unexpected child exit: restarts the child via `ensure()`, prefers
    /// `session/resume` when advertised (US-23 / G7) falling back to
    /// `session/load` (suppressing duplicate replay when in-RAM messages are
    /// already present, or loading history before the new user prompt when
    /// empty), and falls back to `session/new` if neither succeeds or the
    /// native session history is marked broken (`INVALID_THINKING_SIGNATURE`).
    pub(in crate::acp) fn recover_session_after_kill(
        self: &Arc<Self>,
        execution_id: &str,
        thread_harness: &str,
        current_session_id: &str,
    ) -> Result<String, RpcError> {
        let needs_switch = {
            let rt = self
                .shared
                .lock_runtime()
                .map_err(RpcError::reason_only)?;
            rt.meta.harness != thread_harness
        };
        if needs_switch {
            self.stop_child(Duration::from_secs(2));
            let mut rt = self
                .shared
                .lock_runtime()
                .map_err(RpcError::reason_only)?;
            mark_all_threads_for_session_recovery_in_rt(&mut rt);
            rt.meta.harness = thread_harness.to_string();
            rt.meta.model = initial_model_for_harness(thread_harness);
            if thread_harness == "agy" && is_third_party_agy_model_id(&rt.meta.model) {
                rt.meta.model.clear();
            }
            rt.meta.models.clear();
            rt.meta.ready = false;
            rt.meta.reason = None;
            rt.meta.error_code = None;
            rt.meta.error_message = None;
        }
        self.ensure()?;
        let (
            cwd,
            fallback_meta_model,
            stored_model,
            stored_options,
            prior_uses_modes,
            supports_resume,
            supports_load,
            force_new,
        ) = {
            let rt = self
                .shared
                .lock_runtime()
                .map_err(RpcError::reason_only)?;
            let force_new = rt
                .turn_states
                .get(execution_id)
                .is_some_and(|ts| ts.force_new_session_on_recovery);
            let (stored_model, stored_options, prior_uses_modes) = rt
                .threads
                .iter()
                .find(|t| t.execution_id == execution_id)
                .map(|t| {
                    (
                        t.selected_model.clone(),
                        t.selected_options.clone(),
                        t.uses_modes,
                    )
                })
                .unwrap_or_else(|| (None, BTreeMap::new(), false));
            (
                rt.meta.cwd.clone(),
                rt.meta.model.clone(),
                stored_model,
                stored_options,
                prior_uses_modes,
                rt.agent_supports_session_resume,
                rt.agent_supports_load_session,
                force_new,
            )
        };

        if !force_new {
            let driver_prefers_resume = self
                .with_driver(thread_harness, |driver| driver.prefer_session_resume())
                .unwrap_or(false);
            let try_resume_first = supports_resume && (driver_prefers_resume || !supports_load);
            let reattach_res = if try_resume_first {
                match self.request(
                    "session/resume",
                    json!({
                        "sessionId": current_session_id,
                        "cwd": cwd,
                        "mcpServers": [],
                    }),
                    self.session_load_timeout_for(thread_harness),
                ) {
                    Ok(val) => Ok(val),
                    Err(err)
                        if err.reason == HOST_STATE_POISONED || err.reason == "auth_required" =>
                    {
                        Err(err)
                    }
                    Err(_) => self.load_session_for_recovery(
                        execution_id,
                        thread_harness,
                        current_session_id,
                        &cwd,
                    ),
                }
            } else {
                self.load_session_for_recovery(
                    execution_id,
                    thread_harness,
                    current_session_id,
                    &cwd,
                )
            };

            match reattach_res {
                Ok(loaded_val) => {
                    let loaded_sid = loaded_val
                        .get("sessionId")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty() && s.len() <= 200)
                        .unwrap_or(current_session_id)
                        .to_string();
                    let mut parsed_opts = parse_session_config_options(&loaded_val);
                    let _ = self.with_driver(thread_harness, |driver| {
                        driver.post_load_session(
                            &loaded_sid,
                            &loaded_val,
                            &mut parsed_opts,
                            &mut |method, params, timeout| {
                                self.request(method, params, timeout).map_err(|e| e.reason)
                            },
                        );
                    });
                    let uses_modes = loaded_val.get("modes").and_then(Value::as_object).is_some()
                        || prior_uses_modes;
                    let applied_model = self
                        .reapply_persisted_thread_options(
                            &loaded_sid,
                            thread_harness,
                            uses_modes,
                            stored_model.as_deref(),
                            &stored_options,
                            &mut parsed_opts,
                        )
                        .map_err(RpcError::reason_only)?;
                    let normalized = if !parsed_opts.is_empty() {
                        self.normalize_options_for_harness(thread_harness, &parsed_opts)
                    } else {
                        Vec::new()
                    };
                    let mut emitted_options: Vec<ConfigOptionDto> = Vec::new();
                    {
                        let mut rt = self
                            .shared
                            .lock_runtime()
                            .map_err(RpcError::reason_only)?;
                        if let Some(ref model_val) = applied_model
                            && rt.meta.harness == thread_harness
                        {
                            rt.meta.model = model_val.clone();
                        }
                        if let Some(thread) = rt
                            .threads
                            .iter_mut()
                            .find(|t| t.execution_id == execution_id)
                        {
                            thread.acp_session_id = loaded_sid.clone();
                            if !normalized.is_empty() {
                                let merged = merge_resumed_config_options(
                                    &thread.config_options,
                                    normalized,
                                );
                                thread.config_options = merged.clone();
                                emitted_options = merged;
                            }
                            if uses_modes {
                                thread.uses_modes = true;
                            }
                        }
                        if let Some(ts) = rt.turn_states.get_mut(execution_id) {
                            ts.needs_session_recovery = false;
                            ts.force_new_session_on_recovery = false;
                        }
                    }
                    if !emitted_options.is_empty() {
                        self.emit_config_options(execution_id, &emitted_options, "running");
                    }
                    self.persist_thread_index_row(execution_id);
                    return Ok(loaded_sid);
                }
                Err(err)
                    if err.reason == HOST_STATE_POISONED || err.reason == "auth_required" =>
                {
                    if err.reason == "auth_required" {
                        self.fail_with_rpc(&err);
                    }
                    return Err(err);
                }
                Err(_) => {
                    // Fall back to `session/new` on the freshly restarted child so
                    // the thread stays reusable even if the harness rejects resume/load.
                }
            }
        }

        let created = self.request(
            "session/new",
            json!({ "cwd": cwd, "mcpServers": [] }),
            self.session_new_timeout_for(thread_harness),
        )?;
        let new_sid = created
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if new_sid.is_empty() || new_sid.len() > 200 {
            return Err(RpcError::reason_only("harness_refused"));
        }
        let raw_desired_model = stored_model
            .as_deref()
            .unwrap_or(&fallback_meta_model)
            .trim();
        let desired_model = if thread_harness == "agy"
            && is_third_party_agy_model_id(raw_desired_model)
            && self.harness_policy_for("agy").hide_third_party_agy_models
        {
            ""
        } else {
            raw_desired_model
        };
        let mut outcome = self
            .with_driver(thread_harness, |driver| {
                driver.post_create_session(
                    &new_sid,
                    &created,
                    desired_model,
                    &mut |method, params, timeout| {
                        self.request(method, params, timeout).map_err(|e| e.reason)
                    },
                )
            })
            .unwrap_or_default();
        if outcome.config_options.is_empty() {
            outcome.config_options = parse_session_config_options(&created);
        }
        if agy_missing_non_claude_default(thread_harness, desired_model, &created, &outcome) {
            self.stop_child(Duration::from_secs(1));
            if let Ok(mut rt) = self.shared.lock_runtime() {
                rt.meta.ready = false;
                rt.meta.reason = Some("no_default_model".into());
                rt.meta.error_code = None;
                rt.meta.error_message = None;
            } else {
                return Err(RpcError::reason_only(HOST_STATE_POISONED));
            }
            return Err(RpcError::reason_only("no_default_model"));
        }
        let uses_modes = created.get("modes").and_then(Value::as_object).is_some();
        let non_model_options: BTreeMap<String, String> = stored_options
            .iter()
            .filter(|(k, _)| k.as_str() != "model")
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        if !non_model_options.is_empty() {
            let _ = self
                .reapply_persisted_thread_options(
                    &new_sid,
                    thread_harness,
                    uses_modes,
                    None,
                    &non_model_options,
                    &mut outcome.config_options,
                )
                .map_err(RpcError::reason_only)?;
        }
        outcome.config_options =
            self.normalize_options_for_harness(thread_harness, &outcome.config_options);
        let applied_new_model = if !desired_model.is_empty()
            && desired_model != "default"
            && !outcome.clear_selected_model
        {
            Some(desired_model.to_string())
        } else {
            None
        };
        let mut emitted_opts: Vec<ConfigOptionDto> = Vec::new();
        {
            let mut rt = self
                .shared
                .lock_runtime()
                .map_err(RpcError::reason_only)?;
            if rt.meta.harness == thread_harness {
                if let Some(ref model_val) = applied_new_model {
                    rt.meta.model = model_val.clone();
                } else if outcome.clear_selected_model {
                    rt.meta.model.clear();
                }
            }
            if let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|t| t.execution_id == execution_id)
            {
                thread.acp_session_id = new_sid.clone();
                thread.uses_modes = uses_modes;
                if !outcome.config_options.is_empty() {
                    let merged = merge_resumed_config_options(
                        &thread.config_options,
                        outcome.config_options,
                    );
                    thread.config_options = merged.clone();
                    emitted_opts = merged;
                }
            }
            if let Some(ts) = rt.turn_states.get_mut(execution_id) {
                ts.needs_session_recovery = false;
                ts.force_new_session_on_recovery = false;
                // Fresh `session/new` has its own session ID namespace, so
                // closed IDs from the replaced session cannot collide.
                ts.closed_tool_ids.clear();
                ts.closed_message_ids.clear();
            }
        }
        if !emitted_opts.is_empty() {
            self.emit_config_options(execution_id, &emitted_opts, "running");
        }
        self.persist_thread_index_row(execution_id);
        Ok(new_sid)
    }

    /// Execute `session/prompt` with the idle/no-progress watchdog, pending
    /// permission pause, queued-cancel-before-prompt-write ordering, and bounded
    /// cancel-then-kill handling.
    pub(in crate::acp) fn run_prompt_with_watchdog(
        self: &Arc<Self>,
        execution_id: &str,
        session_id: &str,
        prompt_blocks: Vec<Value>,
    ) -> PromptOutcome {
        if self.shared.check_not_poisoned().is_err() {
            return PromptOutcome::Poisoned;
        }
        let (sender, receiver): (Sender<Value>, Receiver<Value>) = mpsc::channel();
        let id = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return PromptOutcome::Poisoned;
            };
            let now = rt.turn_clock.now();
            let id = rt.next_id;
            rt.next_id += 1;
            rt.pending.insert(id, sender);
            if let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            {
                thread.active_prompt_rpc_id = Some(id);
            }
            let ts = rt
                .turn_states
                .entry(execution_id.to_string())
                .or_default();
            ts.accepting_updates = true;
            ts.suppress_recovery_updates = false;
            ts.agy_evidence.clear();
            if let Some(ref mut active) = ts.active {
                active.stage = PromptStage::WritingPrompt;
                active.prompt_written = false;
                active.turn_started_at = now;
                active.last_activity_at = now;
                // Keep any pre-existing user cancel request so it is queued
                // strictly after the prompt line, resetting prior attempt state
                // if this is a fallback replay.
                if active.cancel_requested != Some(CancelReason::UserInterrupt) {
                    active.cancel_requested = None;
                    active.cancel_sent = false;
                }
            } else {
                let mut ctrl = ActivePromptControl::new(now);
                ctrl.stage = PromptStage::WritingPrompt;
                ts.active = Some(ctrl);
            }
            id
        };

        #[cfg(test)]
        {
            let hook = self
                .shared
                .before_prompt_write_hook_for_test
                .lock()
                .ok()
                .and_then(|mut slot| slot.take());
            if let Some(callback) = hook {
                callback();
            }
        }

        let line = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "session/prompt",
            "params": {
                "sessionId": session_id,
                "prompt": prompt_blocks,
            }
        });
        if let Err(reason) = self.write_line(&line.to_string()) {
            let user_cancelled = if let Ok(mut rt) = self.shared.lock_runtime() {
                rt.pending.remove(&id);
                if let Some(thread) = rt.threads.iter_mut().find(|t| {
                    t.execution_id == execution_id && t.active_prompt_rpc_id == Some(id)
                }) {
                    thread.active_prompt_rpc_id = None;
                }
                rt.turn_states
                    .get(execution_id)
                    .and_then(|ts| ts.active.as_ref())
                    .is_some_and(|a| a.cancel_requested == Some(CancelReason::UserInterrupt))
            } else {
                return PromptOutcome::Poisoned;
            };
            if user_cancelled {
                return PromptOutcome::UserCancelled;
            }
            if reason == HOST_STATE_POISONED {
                return PromptOutcome::Poisoned;
            }
            return PromptOutcome::RpcError(RpcError::reason_only(reason));
        }

        // Prompt line has now been written to child stdin. If a cancel arrived
        // while we were writing it, flush `session/cancel` strictly AFTER the
        // prompt line and transition into `Cancelling`.
        let flush_queued_cancel = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return PromptOutcome::Poisoned;
            };
            let now = rt.turn_clock.now();
            if let Some(ts) = rt.turn_states.get_mut(execution_id) {
                if let Some(ref mut active) = ts.active {
                    active.prompt_written = true;
                    active.last_activity_at = now;
                    if let Some(reason) = active.cancel_requested {
                        if !active.cancel_sent {
                            active.cancel_sent = true;
                            active.stage = PromptStage::Cancelling {
                                reason,
                                started_at: now,
                            };
                            ts.accepting_updates = false;
                            true
                        } else {
                            false
                        }
                    } else {
                        active.stage = PromptStage::AwaitingResponse;
                        false
                    }
                } else {
                    false
                }
            } else {
                false
            }
        };
        if flush_queued_cancel {
            self.clear_thread_grants_and_pending(execution_id);
            let _ = self.notify("session/cancel", json!({ "sessionId": session_id }));
        }

        // Main watchdog loop: polls `receiver.recv_timeout(step)` without
        // holding any runtime or policy mutex across blocking waits.
        let outcome = loop {
            enum StepAction {
                Wait {
                    step: Duration,
                    slice_started_at: Duration,
                },
                SendCancel,
                KillChild(CancelReason),
            }

            let action = {
                // Lock order: 1. runtime -> 2. policy.
                let Ok(mut rt) = self.shared.lock_runtime() else {
                    break PromptOutcome::Poisoned;
                };
                let has_pending_permission = match self.shared.lock_policy() {
                    Ok(policy) => policy
                        .pending_permissions
                        .values()
                        .any(|entry| entry.execution_id == execution_id),
                    Err(_) => {
                        break PromptOutcome::Poisoned;
                    }
                };
                let now = rt.turn_clock.now();
                let cfg = rt.turn_watchdog_config;
                let poll = cfg.poll_interval.max(Duration::from_millis(1));
                let Some(ts) = rt.turn_states.get_mut(execution_id) else {
                    break PromptOutcome::RpcError(RpcError::reason_only("unknown_thread"));
                };
                let Some(ref mut active) = ts.active else {
                    break PromptOutcome::RpcError(RpcError::reason_only("unknown_thread"));
                };

                match active.stage {
                    PromptStage::Preparing | PromptStage::WritingPrompt => {
                        active.stage = PromptStage::AwaitingResponse;
                        StepAction::Wait {
                            step: poll,
                            slice_started_at: now,
                        }
                    }
                    PromptStage::AwaitingResponse => {
                        if let Some(reason) = active.cancel_requested {
                            if !active.cancel_sent {
                                active.cancel_sent = true;
                                active.stage = PromptStage::Cancelling {
                                    reason,
                                    started_at: now,
                                };
                                ts.accepting_updates = false;
                                StepAction::SendCancel
                            } else {
                                active.stage = PromptStage::Cancelling {
                                    reason,
                                    started_at: now,
                                };
                                ts.accepting_updates = false;
                                StepAction::Wait {
                                    step: poll.min(cfg.cancel_wait_timeout),
                                    slice_started_at: now,
                                }
                            }
                        } else if has_pending_permission {
                            // Pending user approval pauses the idle watchdog.
                            active.last_activity_at = now;
                            if let Some(max_dur) = cfg.max_turn_duration {
                                let total = now.saturating_sub(active.turn_started_at);
                                if total >= max_dur {
                                    active.cancel_requested =
                                        Some(CancelReason::MaxDurationCeiling);
                                    active.cancel_sent = true;
                                    active.stage = PromptStage::Cancelling {
                                        reason: CancelReason::MaxDurationCeiling,
                                        started_at: now,
                                    };
                                    ts.accepting_updates = false;
                                    StepAction::SendCancel
                                } else {
                                    StepAction::Wait {
                                        step: max_dur.saturating_sub(total).min(poll),
                                        slice_started_at: now,
                                    }
                                }
                            } else {
                                StepAction::Wait {
                                    step: poll,
                                    slice_started_at: now,
                                }
                            }
                        } else {
                            let max_exceeded = cfg.max_turn_duration.is_some_and(|max_dur| {
                                now.saturating_sub(active.turn_started_at) >= max_dur
                            });
                            if max_exceeded {
                                active.cancel_requested = Some(CancelReason::MaxDurationCeiling);
                                active.cancel_sent = true;
                                active.stage = PromptStage::Cancelling {
                                    reason: CancelReason::MaxDurationCeiling,
                                    started_at: now,
                                };
                                ts.accepting_updates = false;
                                StepAction::SendCancel
                            } else {
                                let idle_elapsed = now.saturating_sub(active.last_activity_at);
                                if idle_elapsed >= cfg.idle_timeout {
                                    active.cancel_requested = Some(CancelReason::IdleTimeout);
                                    active.cancel_sent = true;
                                    active.stage = PromptStage::Cancelling {
                                        reason: CancelReason::IdleTimeout,
                                        started_at: now,
                                    };
                                    ts.accepting_updates = false;
                                    StepAction::SendCancel
                                } else {
                                    let mut remaining =
                                        cfg.idle_timeout.saturating_sub(idle_elapsed);
                                    if let Some(max_dur) = cfg.max_turn_duration {
                                        let total = now.saturating_sub(active.turn_started_at);
                                        remaining = remaining.min(max_dur.saturating_sub(total));
                                    }
                                    StepAction::Wait {
                                        step: remaining.min(poll),
                                        slice_started_at: now,
                                    }
                                }
                            }
                        }
                    }
                    PromptStage::Cancelling { reason, started_at } => {
                        let elapsed = now.saturating_sub(started_at);
                        if elapsed >= cfg.cancel_wait_timeout {
                            rt.pending.remove(&id);
                            if let Some(thread) = rt.threads.iter_mut().find(|t| {
                                t.execution_id == execution_id
                                    && t.active_prompt_rpc_id == Some(id)
                            }) {
                                thread.active_prompt_rpc_id = None;
                            }
                            if let Some(ts) = rt.turn_states.get_mut(execution_id) {
                                ts.accepting_updates = false;
                            }
                            StepAction::KillChild(reason)
                        } else {
                            let remaining = cfg.cancel_wait_timeout.saturating_sub(elapsed);
                            StepAction::Wait {
                                step: remaining.min(poll),
                                slice_started_at: now,
                            }
                        }
                    }
                }
            };

            match action {
                StepAction::SendCancel => {
                    self.clear_thread_grants_and_pending(execution_id);
                    let _ = self.notify("session/cancel", json!({ "sessionId": session_id }));
                    continue;
                }
                StepAction::KillChild(cause) => {
                    self.kill_unresponsive_child_and_mark_recovery();
                    break PromptOutcome::KilledAfterCancel { cause };
                }
                StepAction::Wait {
                    step,
                    slice_started_at,
                } => match receiver.recv_timeout(step) {
                    Ok(value) => {
                        let cancel_cause = {
                            let Ok(mut rt) = self.shared.lock_runtime() else {
                                break PromptOutcome::Poisoned;
                            };
                            if let Some(thread) = rt.threads.iter_mut().find(|t| {
                                t.execution_id == execution_id
                                    && t.active_prompt_rpc_id == Some(id)
                            }) {
                                thread.active_prompt_rpc_id = None;
                            }
                            if let Some(ts) = rt.turn_states.get_mut(execution_id) {
                                ts.accepting_updates = false;
                                ts.active.as_ref().and_then(|a| match a.stage {
                                    PromptStage::Cancelling { reason, .. } => Some(reason),
                                    _ => a.cancel_requested,
                                })
                            } else {
                                None
                            }
                        };
                        match cancel_cause {
                            Some(CancelReason::IdleTimeout) => {
                                break PromptOutcome::IdleTimeoutCancelled;
                            }
                            Some(CancelReason::MaxDurationCeiling) => {
                                break PromptOutcome::MaxDurationCancelled;
                            }
                            Some(CancelReason::UserInterrupt) => {
                                // Once operator Stop closed `accepting_updates` and sent
                                // `session/cancel`, trailing tool/message updates may have
                                // been dropped, so settle as cancelled regardless of any
                                // racing `end_turn` stopReason.
                                break PromptOutcome::UserCancelled;
                            }
                            None => {
                                if let Some(err) = value.get("error") {
                                    break PromptOutcome::RpcError(parse_jsonrpc_error(err));
                                }
                                break PromptOutcome::Completed(
                                    value.get("result").cloned().unwrap_or(json!({})),
                                );
                            }
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => {
                        // Guard against host OS suspend/wake clock jumps (e.g.
                        // Windows Modern Standby QPC advance) on real host clocks.
                        if let Ok(mut rt) = self.shared.lock_runtime()
                            && rt.turn_clock.guards_host_sleep_overrun() {
                                let after = rt.turn_clock.now();
                                let overrun = after.saturating_sub(slice_started_at);
                                if overrun > step.saturating_add(HOST_SLEEP_OVERRUN_TOLERANCE)
                                    && let Some(ts) = rt.turn_states.get_mut(execution_id)
                                        && let Some(ref mut active) = ts.active
                                            && matches!(active.stage, PromptStage::AwaitingResponse) {
                                                active.last_activity_at = after;
                                            }
                            }
                        continue;
                    }
                    Err(RecvTimeoutError::Disconnected) => {
                        if self.shared.is_poisoned() {
                            break PromptOutcome::Poisoned;
                        }
                        let (frame_too_large, cancel_cause) = {
                            let Ok(mut rt) = self.shared.lock_runtime() else {
                                break PromptOutcome::Poisoned;
                            };
                            rt.pending.remove(&id);
                            if let Some(thread) = rt.threads.iter_mut().find(|t| {
                                t.execution_id == execution_id
                                    && t.active_prompt_rpc_id == Some(id)
                            }) {
                                thread.active_prompt_rpc_id = None;
                            }
                            let ftl =
                                rt.meta.reason.as_deref() == Some("protocol_frame_too_large");
                            let cause = rt.turn_states.get_mut(execution_id).and_then(|ts| {
                                ts.accepting_updates = false;
                                ts.needs_session_recovery = true;
                                ts.active.as_ref().and_then(|a| match a.stage {
                                    PromptStage::Cancelling { reason, .. } => Some(reason),
                                    _ => a.cancel_requested,
                                })
                            });
                            (ftl, cause)
                        };
                        if frame_too_large {
                            break PromptOutcome::RpcError(RpcError::reason_only(
                                "protocol_frame_too_large",
                            ));
                        }
                        if let Some(cause) = cancel_cause {
                            // Child exited while cancelling; reap cleanly and mark recovery.
                            self.kill_unresponsive_child_and_mark_recovery();
                            break match cause {
                                CancelReason::UserInterrupt => PromptOutcome::UserCancelled,
                                CancelReason::IdleTimeout => PromptOutcome::IdleTimeoutCancelled,
                                CancelReason::MaxDurationCeiling => {
                                    PromptOutcome::MaxDurationCancelled
                                }
                            };
                        }
                        break PromptOutcome::RpcError(RpcError::reason_only("harness_exited"));
                    }
                },
            }
        };

        // Ensure `active_prompt_rpc_id` and per-attempt write state are cleared on exit
        // (so a subsequent fallback-confirm phase does not look like an in-flight RPC).
        if let Ok(mut rt) = self.shared.lock_runtime() {
            rt.pending.remove(&id);
            if let Some(thread) = rt.threads.iter_mut().find(|t| {
                t.execution_id == execution_id && t.active_prompt_rpc_id == Some(id)
            }) {
                thread.active_prompt_rpc_id = None;
            }
            if let Some(ts) = rt.turn_states.get_mut(execution_id)
                && let Some(ref mut active) = ts.active {
                    active.prompt_written = false;
                    active.stage = PromptStage::Preparing;
                }
        }
        outcome
    }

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

    /// Stop/interrupt an execution.
    ///
    /// - When a `prompt()` turn is actively executing for `execution_id`:
    ///   aborts any pending permissions/grants, queues `session/cancel` if the
    ///   prompt line has not been written yet (otherwise sends `session/cancel`
    ///   immediately), and waits until the turn has actually ended (or the
    ///   unresponsive child has been killed and reaped) before returning.
    /// - When no `prompt()` turn is active (e.g. idle thread or synthetic unit
    ///   test): clears pending permissions/grants, sends `session/cancel`,
    ///   settles open tool rows to `"cancelled"`, and returns `"interrupted"`.
    pub(in crate::acp) fn interrupt_turn(self: &Arc<Self>, execution_id: &str) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        enum InterruptPlan {
            ActiveTurn {
                acp_session_id: String,
                harness: String,
                send_cancel_now: bool,
                wait_rx: Receiver<AcpReply>,
                wait_bound: Duration,
            },
            NoActiveTurn {
                acp_session_id: String,
                harness: String,
            },
        }

        let (plan, queue_cleared) = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            let Some(thread_idx) = rt
                .threads
                .iter()
                .position(|thread| thread.execution_id == execution_id)
            else {
                return AcpReply::failure("unknown_thread");
            };
            let acp_session_id = rt.threads[thread_idx].acp_session_id.clone();
            let harness = rt.threads[thread_idx].harness.clone();
            let now = rt.turn_clock.now();
            let cancel_wait = rt.turn_watchdog_config.cancel_wait_timeout;
            let mut cleared_queue = false;
            let plan = if let Some(ts) = rt.turn_states.get_mut(execution_id) {
                if !ts.queued_followups.is_empty() {
                    ts.queued_followups.clear();
                    cleared_queue = true;
                }
                if let Some(ref mut active) = ts.active {
                    let (tx, rx) = mpsc::channel();
                    active.waiters.push(tx);
                    if active.cancel_requested.is_none() {
                        active.cancel_requested = Some(CancelReason::UserInterrupt);
                    }
                    let send_cancel_now = active.prompt_written && !active.cancel_sent;
                    if send_cancel_now {
                        active.cancel_sent = true;
                        let reason = active
                            .cancel_requested
                            .unwrap_or(CancelReason::UserInterrupt);
                        active.stage = PromptStage::Cancelling {
                            reason,
                            started_at: now,
                        };
                        ts.accepting_updates = false;
                    }
                    InterruptPlan::ActiveTurn {
                        acp_session_id,
                        harness,
                        send_cancel_now,
                        wait_rx: rx,
                        wait_bound: cancel_wait.saturating_add(Duration::from_secs(5)),
                    }
                } else {
                    InterruptPlan::NoActiveTurn {
                        acp_session_id,
                        harness,
                    }
                }
            } else {
                InterruptPlan::NoActiveTurn {
                    acp_session_id,
                    harness,
                }
            };
            if cleared_queue {
                rt.threads[thread_idx].queued_prompts = 0;
            }
            (plan, cleared_queue)
        };

        if queue_cleared {
            self.emit(json!({
                "executionId": execution_id,
                "kind": "queue",
                "queuedPrompts": 0,
                "queuedMessages": [],
                "status": "interrupted",
            }));
        }

        self.disarm_grok_watchdog(execution_id);
        self.clear_thread_grants_and_pending(execution_id);

        match plan {
            InterruptPlan::ActiveTurn {
                acp_session_id,
                harness,
                send_cancel_now,
                wait_rx,
                wait_bound,
            } => {
                if send_cancel_now {
                    let _ = self.notify("session/cancel", json!({ "sessionId": acp_session_id }));
                }
                match wait_rx.recv_timeout(wait_bound) {
                    Ok(reply) => reply,
                    Err(_) => {
                        if self.shared.is_poisoned() {
                            return AcpReply::failure(HOST_STATE_POISONED);
                        }
                        // Never claim "interrupted" before the turn actually ended.
                        AcpReply::failure_for_thread(
                            execution_id.to_string(),
                            &harness,
                            "running",
                            "cancel_pending",
                        )
                    }
                }
            }
            InterruptPlan::NoActiveTurn {
                acp_session_id,
                harness,
            } => {
                if let Err(reason) =
                    self.notify("session/cancel", json!({ "sessionId": acp_session_id }))
                {
                    return AcpReply::failure(reason);
                }
                let settled_tools = {
                    let Ok(mut rt) = self.shared.lock_runtime() else {
                        return AcpReply::failure(HOST_STATE_POISONED);
                    };
                    let settled = if let Some(thread) = rt
                        .threads
                        .iter_mut()
                        .find(|thread| thread.execution_id == execution_id)
                    {
                        thread.status = "interrupted".into();
                        settle_thread_thinking(thread);
                        settle_open_tools(thread, false)
                    } else {
                        Vec::new()
                    };
                    let rt = &mut *rt;
                    let idx = rt
                        .threads
                        .iter()
                        .position(|thread| thread.execution_id == execution_id);
                    if let Some(ts) = rt.turn_states.get_mut(execution_id) {
                        ts.accepting_updates = false;
                        if let Some(i) = idx {
                            record_closed_turn_ids(ts, &rt.threads[i]);
                        }
                    }
                    settled
                };
                for payload in settled_tools {
                    self.emit(payload);
                }
                self.emit(json!({
                    "executionId": execution_id,
                    "kind": "status",
                    "status": "interrupted",
                }));
                AcpReply::success(Some(execution_id.to_string()), &harness, "interrupted")
            }
        }
    }
}
