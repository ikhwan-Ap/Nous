// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Guarded 1-hop ACP desk auto-fallback and per-replay consent confirmation (`OQ-4`).

use super::protocol::RpcError;
use super::provider_env::is_third_party_agy_model_id;
use super::turn_settlement::{settle_open_tools, settle_thread_thinking};
use super::turn_watchdog::{
    PromptOutcome, REASON_HARNESS_KILLED_AFTER_CANCEL, REASON_TURN_IDLE_TIMEOUT,
    REASON_TURN_MAX_DURATION_EXCEEDED,
};
use super::{
    agy_missing_non_claude_default, initial_model_for_harness, parse_session_config_options,
    usable_id, AcpReply, AcpRuntime, PendingFallbackReplayEntry, HOST_STATE_POISONED,
};
use crate::settings_store::{resolve_effective_settings, MAX_FALLBACK_HOPS};
use serde_json::{json, Value};
use std::sync::mpsc;
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const FALLBACK_REPLAY_CONFIRM_TIMEOUT: Duration = Duration::from_secs(60);

pub(in crate::acp) enum FallbackAttemptOutcome {
    NotEligible,
    CancelledConsentRequired,
    Poisoned,
    Replayed {
        to_harness: String,
        outcome: PromptOutcome,
    },
}

pub(in crate::acp) fn classify_fallback_reason_code(err_reason: &str) -> &'static str {
    match err_reason {
        "rate_limit" => "rate_limit",
        "auth_required" => "auth_required",
        "not_running" | "harness_missing" | "harness_exited" | "harness_unavailable" => {
            "harness_unavailable"
        }
        REASON_TURN_IDLE_TIMEOUT
        | REASON_TURN_MAX_DURATION_EXCEEDED
        | REASON_HARNESS_KILLED_AFTER_CANCEL
        | "harness_timeout"
        | "timeout" => "timeout",
        _ => "turn_failed",
    }
}

impl AcpRuntime {
    pub fn set_fallback_replay_timeout(&self, timeout: Duration) {
        if self.shared.is_poisoned() {
            return;
        }
        if let Ok(mut policy) = self.shared.lock_policy() {
            policy.fallback_replay_timeout = timeout;
        }
    }

    pub fn respond_fallback_replay(&self, request_id: &str, confirmed: bool) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        if !usable_id(request_id) {
            return AcpReply::failure("unknown_request");
        }
        let Ok(mut policy) = self.shared.lock_policy() else {
            return AcpReply::failure(HOST_STATE_POISONED);
        };
        let entry = policy.pending_fallback_replays.remove(request_id);
        drop(policy);
        let Some(entry) = entry else {
            return AcpReply::failure("unknown_request");
        };
        let _ = entry.sender.send(confirmed);
        AcpReply::success(
            Some(entry.execution_id),
            &entry.to_harness,
            if confirmed { "confirmed" } else { "cancelled" },
        )
    }

    pub(in crate::acp) fn try_auto_fallback_turn(
        self: &Arc<Self>,
        execution_id: &str,
        from_harness: &str,
        err_reason: &str,
        user_text: &str,
        k5_block: Option<&str>,
        continuity_handoff: Option<&str>,
    ) -> FallbackAttemptOutcome {
        if self.shared.is_poisoned() {
            return FallbackAttemptOutcome::Poisoned;
        }
        let bound_project = self.bound_project_id();
        let global = self.shared.settings_store.load().unwrap_or_default();
        let readiness = self.harness_readiness_map_for_project(&global, bound_project.as_deref());
        let effective = resolve_effective_settings(
            &global,
            bound_project.as_deref(),
            &readiness,
            |k| std::env::var(k).ok(),
        );
        if !effective.fallback.auto_fallback_enabled || MAX_FALLBACK_HOPS == 0 {
            return FallbackAttemptOutcome::NotEligible;
        }

        let cooldown_dur = Duration::from_secs(effective.fallback.cooldown_seconds);
        let now = Instant::now();
        let request_id = uuid::Uuid::new_v4().simple().to_string();
        let (tx, rx) = mpsc::channel();

        let (to_harness, includes_summary, timeout) = {
            let Ok(mut policy) = self.shared.lock_policy() else {
                return FallbackAttemptOutcome::Poisoned;
            };
            policy.harness_cooldowns.insert(from_harness.to_string(), now);
            let fb_entry = policy
                .thread_fallback_states
                .entry(execution_id.to_string())
                .or_default();
            fb_entry.visited_harnesses.insert(from_harness.to_string());
            let visited_snapshot = fb_entry.visited_harnesses.clone();
            let rehydrated_from_index = fb_entry.rehydrated_from_index;

            // Select first eligible target from `H4` `effective_fallback_order` (already excludes
            // held `grok-build`, disabled providers, and any harness without `signed_in == Some(true)`).
            policy
                .harness_cooldowns
                .retain(|_, started| now.saturating_duration_since(*started) < cooldown_dur);
            let selected = effective
                .effective_fallback_order
                .iter()
                .find(|candidate| {
                    let kind = candidate.as_str();
                    if kind == from_harness || visited_snapshot.contains(kind) {
                        return false;
                    }
                    if policy.harness_cooldowns.contains_key(kind) {
                        return false;
                    }
                    // OQ-2: never auto-fallback into `agy` when locked to a `claude-*` model.
                    if kind == "agy"
                        && let Some(agy_cfg) = effective.providers.get("agy")
                            && is_third_party_agy_model_id(&agy_cfg.selected_model) {
                                return false;
                            }
                    true
                })
                .cloned();
            let Some(to_harness) = selected else {
                return FallbackAttemptOutcome::NotEligible;
            };
            let timeout = policy.fallback_replay_timeout;
            policy.pending_fallback_replays.insert(
                request_id.clone(),
                PendingFallbackReplayEntry {
                    execution_id: execution_id.to_string(),
                    to_harness: to_harness.clone(),
                    sender: tx,
                },
            );
            (to_harness, rehydrated_from_index, timeout)
        };

        let reason_code = classify_fallback_reason_code(err_reason);
        let includes_k5 = k5_block.is_some();
        let includes_summary = includes_summary || continuity_handoff.is_some();
        let prompt_bytes = user_text.len()
            + k5_block.map_or(0, str::len)
            + continuity_handoff.map_or(0, str::len);
        let expires_in_ms = timeout.as_millis() as u64;

        // OQ-4: Pause BEFORE sending any bytes across the harness/provider boundary.
        self.emit(json!({
            "executionId": execution_id,
            "kind": "fallback_replay_pending",
            "requestId": request_id,
            "fromHarness": from_harness,
            "toHarness": to_harness,
            "reasonCode": reason_code,
            "promptBytes": prompt_bytes,
            "contextScope": {
                "includesPrompt": true,
                "includesK5StartContext": includes_k5,
                "includesRehydratedSummary": includes_summary,
            },
            "expiresInMs": expires_in_ms,
        }));

        let confirmed = match rx.recv_timeout(timeout) {
            Ok(choice) => choice,
            Err(_) => {
                if let Ok(mut policy) = self.shared.lock_policy() {
                    policy.pending_fallback_replays.remove(&request_id);
                } else {
                    return FallbackAttemptOutcome::Poisoned;
                }
                false
            }
        };

        if self.shared.is_poisoned() {
            return FallbackAttemptOutcome::Poisoned;
        }

        if !confirmed {
            let settled_tools = {
                let Ok(mut rt) = self.shared.lock_runtime() else {
                    return FallbackAttemptOutcome::Poisoned;
                };
                if let Some(thread) = rt
                    .threads
                    .iter_mut()
                    .find(|t| t.execution_id == execution_id)
                {
                    thread.status = "interrupted".into();
                    settle_thread_thinking(thread);
                    settle_open_tools(thread, false)
                } else {
                    Vec::new()
                }
            };
            for payload in settled_tools {
                self.emit(payload);
            }
            self.persist_thread_index_row(execution_id);
            self.emit(json!({
                "executionId": execution_id,
                "kind": "fallback_replay_cancelled",
                "requestId": request_id,
                "fromHarness": from_harness,
                "toHarness": to_harness,
                "reasonCode": "consent_required",
            }));
            self.record(
                execution_id,
                "turn_cancelled",
                json!({
                    "label": "Turn cancelled",
                    "status": "cancelled",
                    "outcome": "cancelled",
                    "reasonCode": "consent_required",
                    "harness": from_harness,
                }),
            );
            self.emit(json!({
                "executionId": execution_id,
                "kind": "status",
                "status": "interrupted",
            }));
            return FallbackAttemptOutcome::CancelledConsentRequired;
        }

        // Confirmed for THIS single replay event (`OQ-4` — never saved as standing consent).
        // Settle any open tool rows from the failed `from_harness` attempt before switching.
        let prior_settled = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return FallbackAttemptOutcome::Poisoned;
            };
            if let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|t| t.execution_id == execution_id)
            {
                settle_open_tools(thread, false)
            } else {
                Vec::new()
            }
        };
        for payload in prior_settled {
            self.emit(payload);
        }

        // Switch child process to `to_harness`, open session, and replay max 1 hop.
        self.stop_child(Duration::from_secs(2));
        {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return FallbackAttemptOutcome::Poisoned;
            };
            rt.meta.harness = to_harness.clone();
            rt.meta.model = initial_model_for_harness(&to_harness);
            if to_harness == "agy" && is_third_party_agy_model_id(&rt.meta.model) {
                rt.meta.model.clear();
            }
            rt.meta.models.clear();
            rt.meta.ready = false;
            rt.meta.reason = None;
            rt.meta.error_code = None;
            rt.meta.error_message = None;
        }

        if let Err(err) = self.ensure() {
            return FallbackAttemptOutcome::Replayed {
                to_harness,
                outcome: PromptOutcome::RpcError(err),
            };
        }

        let (cwd, desired_model) = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return FallbackAttemptOutcome::Poisoned;
            };
            (rt.meta.cwd.clone(), rt.meta.model.clone())
        };
        let created = match self.request(
            "session/new",
            json!({ "cwd": cwd, "mcpServers": [] }),
            self.session_new_timeout_for(&to_harness),
        ) {
            Ok(v) => v,
            Err(err) => {
                return FallbackAttemptOutcome::Replayed {
                    to_harness,
                    outcome: PromptOutcome::RpcError(err),
                }
            }
        };
        let new_session_id = created
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if new_session_id.is_empty() || new_session_id.len() > 200 {
            return FallbackAttemptOutcome::Replayed {
                to_harness,
                outcome: PromptOutcome::RpcError(RpcError::reason_only("harness_refused")),
            };
        }

        let mut outcome = self
            .with_driver(&to_harness, |driver| {
                driver.post_create_session(
                    &new_session_id,
                    &created,
                    &desired_model,
                    &mut |method, params, t| self.request(method, params, t).map_err(|e| e.reason),
                )
            })
            .unwrap_or_default();
        if outcome.config_options.is_empty() {
            outcome.config_options = parse_session_config_options(&created);
        }
        // OQ-2: ensure fallback onto `agy` never leaves a `claude-*` model selected on the wire.
        if agy_missing_non_claude_default(&to_harness, &desired_model, &created, &outcome) {
            self.stop_child(Duration::from_secs(1));
            if let Ok(mut rt) = self.shared.lock_runtime() {
                rt.meta.ready = false;
                rt.meta.reason = Some("no_default_model".into());
                rt.meta.error_code = None;
                rt.meta.error_message = None;
            } else {
                return FallbackAttemptOutcome::Poisoned;
            }
            return FallbackAttemptOutcome::Replayed {
                to_harness,
                outcome: PromptOutcome::RpcError(RpcError::reason_only("no_default_model")),
            };
        }
        outcome.config_options =
            self.normalize_options_for_harness(&to_harness, &outcome.config_options);

        let uses_modes = created.get("modes").and_then(Value::as_object).is_some();
        let next_opts = outcome.config_options.clone();
        let to_active_source = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return FallbackAttemptOutcome::Poisoned;
            };
            let source = rt.active_source;
            rt.thread_active_sources
                .insert(execution_id.to_string(), source);
            if let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|t| t.execution_id == execution_id)
            {
                thread.acp_session_id = new_session_id.clone();
                thread.harness = to_harness.clone();
                thread.uses_modes = uses_modes;
                thread.config_options = outcome.config_options;
                thread.selected_model = None;
                thread.selected_options.clear();
                thread.unconsumed_user_prompt = Some(user_text.to_string());
                thread.consumed_prompt_message_id = None;
            }
            if let Some(ts) = rt.turn_states.get_mut(execution_id) {
                ts.needs_session_recovery = false;
                ts.force_new_session_on_recovery = false;
                // Fresh `session/new` on the target harness has its own session
                // ID namespace, so closed IDs from the old session cannot collide.
                ts.closed_tool_ids.clear();
                ts.closed_message_ids.clear();
            }
            source
        };
        {
            let Ok(mut policy) = self.shared.lock_policy() else {
                return FallbackAttemptOutcome::Poisoned;
            };
            let entry = policy
                .thread_fallback_states
                .entry(execution_id.to_string())
                .or_default();
            entry.visited_harnesses.insert(to_harness.clone());
        }

        self.persist_thread_index_row(execution_id);
        self.record(
            execution_id,
            "provider_fallback",
            json!({
                "label": "Provider fallback",
                "harness": to_harness,
                "fromHarness": from_harness,
                "toHarness": to_harness,
                "reasonCode": reason_code,
                "activeSource": to_active_source.as_str(),
                "status": "running",
            }),
        );
        self.emit(json!({
            "executionId": execution_id,
            "kind": "provider_fallback",
            "fromHarness": from_harness,
            "toHarness": to_harness,
            "reasonCode": reason_code,
            "activeSource": to_active_source.as_str(),
        }));
        if !next_opts.is_empty() {
            self.emit_config_options(execution_id, &next_opts, "running");
        }

        let mut replay_blocks = Vec::with_capacity(3);
        if let Some(k5) = k5_block {
            replay_blocks.push(json!({ "type": "text", "text": k5 }));
        }
        if let Some(handoff) = continuity_handoff {
            replay_blocks.push(json!({ "type": "text", "text": handoff }));
        }
        replay_blocks.push(json!({ "type": "text", "text": user_text }));

        let replay_outcome = if self.has_pre_write_user_cancel(execution_id) {
            PromptOutcome::UserCancelled
        } else {
            self.run_prompt_with_watchdog(execution_id, &new_session_id, replay_blocks)
        };
        self.disarm_grok_watchdog(execution_id);

        FallbackAttemptOutcome::Replayed {
            to_harness,
            outcome: replay_outcome,
        }
    }
}
