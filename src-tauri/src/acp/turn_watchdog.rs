// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Idle/no-progress turn watchdog, turn-gating state, and `interrupt_turn` for
//! ACP `session/prompt` turns.
//!
//! Tool-row merging and turn finalization live in `turn_settlement.rs`;
//! kill-and-recover session restoration lives in `session_recovery.rs`.

use super::integrations::antigravity::turn_outcome::AgyTurnEvidence;
use super::protocol::{extract_message_id, parse_jsonrpc_error, RpcError};
pub use super::turn_settlement::MAX_QUEUED_FOLLOWUPS;
use super::turn_settlement::{
    normalize_explicit_tool_id, settle_open_tools, settle_thread_thinking, TOOL_ID_FALLBACK,
};
use super::{AcpReply, AcpRuntime, RuntimeState, Thread, HOST_STATE_POISONED};
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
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
    pub(in crate::acp) fn new(now: Duration) -> Self {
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

pub(in crate::acp) fn record_closed_turn_ids(ts: &mut ThreadTurnState, thread: &Thread) {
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
