// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! ACP session and turn lifecycle: `status()`, `threads()`, `open()`, `prompt()`,
//! `interrupt()`, and durable thread-index row persistence.

use super::context_bridge::fetch_first_prompt_k5_context;
use super::fallback::FallbackAttemptOutcome;
use super::integrations::antigravity::turn_outcome::classify_agy_turn_outcome;
use super::protocol::{push_message_with_id, RpcError};
use super::provider_env::is_third_party_agy_model_id;
use super::thread_index::{
    compute_cwd_digest, now_iso8601_utc, sanitize_persisted_thread_title, ResumableThreadRow,
};
use super::turn_settlement::{
    queued_message_previews, TurnErrorDetail, TurnFinishStep, MAX_QUEUED_FOLLOWUPS,
};
use super::turn_watchdog::{begin_prompt_turn_in_rt, ActiveTurnGuard, PromptOutcome};
use super::{
    agy_missing_non_claude_default, contains_reserved_host_context_delimiter,
    parse_session_config_options, usable_id, AcpReply, AcpRuntime, Thread, ThreadFallbackState,
    ThreadSnapshot, HOST_STATE_POISONED,
};
use crate::endpoint::LocalAdmissionAuthority;
use crate::settings_store::{is_valid_project_id, resolve_effective_settings};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::time::Duration;

pub(in crate::acp) const PROMPT_LIMIT: usize = 65_536;

impl AcpRuntime {
    pub(in crate::acp) fn persist_thread_index_row(&self, execution_id: &str) {
        let row = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return;
            };
            let active_source = rt
                .thread_active_sources
                .get(execution_id)
                .copied()
                .unwrap_or(rt.active_source);
            let cwd = &rt.meta.cwd;
            rt.threads
                .iter()
                .find(|t| t.execution_id == execution_id)
                .map(|t| ResumableThreadRow {
                    execution_id: t.execution_id.clone(),
                    harness: t.harness.clone(),
                    acp_session_id: t.acp_session_id.clone(),
                    cwd_digest: compute_cwd_digest(cwd),
                    title: sanitize_persisted_thread_title(&t.title, &t.harness),
                    status: t.status.clone(),
                    base_sha: t.base_sha.clone(),
                    head_sha: t.head_sha.clone(),
                    selected_model: t.selected_model.clone(),
                    selected_options: t.selected_options.clone(),
                    active_source,
                    updated_at: now_iso8601_utc(),
                })
        };
        if let Some(row) = row {
            let _ = self.shared.thread_index.upsert(row);
        }
    }

    pub fn status(self: &Arc<Self>) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        let kind = match self.shared.lock_runtime() {
            Ok(rt) => rt.meta.harness.clone(),
            Err(reason) => return AcpReply::failure(reason),
        };
        if self.with_driver(&kind, |_| ()).is_err() {
            return AcpReply::failure("harness_unsupported");
        }
        let bound_project = self.bound_project_id();
        let global = self.shared.settings_store.load().unwrap_or_default();
        let empty_readiness = BTreeMap::new();
        let effective = resolve_effective_settings(
            &global,
            bound_project.as_deref(),
            &empty_readiness,
            |k| std::env::var(k).ok(),
        );
        let p_settings = effective.providers.get(&kind);
        if self.resolve_provider_binary(&kind, p_settings).is_none() {
            return AcpReply::failure("harness_missing");
        }
        {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            if rt.meta.ready {
                return AcpReply::success(None, &kind, "ready");
            }
            if rt.meta.reason.is_some() {
                return AcpReply::failure_with_detail(
                    rt.meta.reason.as_deref().unwrap_or("not_running"),
                    Some(&kind),
                    rt.meta.error_code,
                    rt.meta.error_message.clone(),
                );
            }
        }
        if let Err(err) = self.ensure() {
            return AcpReply::failure_with_detail(&err.reason, Some(&kind), err.code, err.message);
        }
        AcpReply::success(None, &kind, "ready")
    }

    pub fn threads(self: &Arc<Self>) -> Vec<ThreadSnapshot> {
        if self.shared.is_poisoned() {
            return Vec::new();
        }
        let Ok(rt) = self.shared.lock_runtime() else {
            return Vec::new();
        };
        rt.threads
            .iter()
            .map(|thread| {
                let thinking_ms = if thread.thinking_active {
                    thread
                        .thinking_started_at
                        .map_or(thread.thinking_ms, |started| {
                            thread
                                .thinking_ms
                                .saturating_add(started.elapsed().as_millis() as u64)
                        })
                } else {
                    thread.thinking_ms
                };
                let (queued_prompts, queued_messages) = rt
                    .turn_states
                    .get(&thread.execution_id)
                    .map(|ts| {
                        let count = ts.queued_followups.len().max(thread.queued_prompts);
                        let previews = queued_message_previews(&ts.queued_followups);
                        (count, previews)
                    })
                    .unwrap_or((thread.queued_prompts, Vec::new()));
                ThreadSnapshot {
                    execution_id: thread.execution_id.clone(),
                    prior_execution_id: thread.prior_execution_id.clone(),
                    title: thread.title.clone(),
                    status: thread.status.clone(),
                    harness: thread.harness.clone(),
                    messages: thread.messages.clone(),
                    tools: thread.tools.clone(),
                    plan: thread.plan.clone(),
                    files: thread.files.clone(),
                    usage: thread.usage.clone(),
                    opened_files: thread.opened_files.clone(),
                    edited_files: thread.edited_files.clone(),
                    base_sha: thread.base_sha.clone(),
                    head_sha: thread.head_sha.clone(),
                    thinking_active: thread.thinking_active,
                    thinking_ms,
                    config_options: thread.config_options.clone(),
                    queued_prompts,
                    queued_messages,
                }
            })
            .collect()
    }

    pub fn open(self: &Arc<Self>, session: &str) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        if !usable_id(session) {
            return AcpReply::failure("invalid_input");
        }
        if let Err(err) = self.ensure() {
            let active_harness = self
                .shared
                .lock_runtime()
                .ok()
                .map(|rt| rt.meta.harness.clone());
            return AcpReply::failure_with_detail(
                &err.reason,
                active_harness.as_deref(),
                err.code,
                err.message,
            );
        }
        #[cfg(test)]
        let test_endpoint = self
            .shared
            .admission_endpoint_for_test
            .lock()
            .ok()
            .and_then(|guard| guard.clone());
        #[cfg(test)]
        let start_reply = if test_endpoint.is_some() {
            LocalAdmissionAuthority::with_path(test_endpoint).start_session(session)
        } else {
            LocalAdmissionAuthority::default().start_session(session)
        };
        #[cfg(not(test))]
        let start_reply = LocalAdmissionAuthority::default().start_session(session);
        let (status, body) = match start_reply {
            Ok(reply) => reply,
            Err(_) => return AcpReply::failure("authority_unavailable"),
        };
        if !(200..300).contains(&status) {
            return AcpReply::failure("authority_unavailable");
        }
        let parsed: Value = match serde_json::from_str(&body) {
            Ok(value) => value,
            Err(_) => return AcpReply::failure("authority_unavailable"),
        };
        let execution_id = parsed
            .get("executionId")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_string();
        if !usable_id(&execution_id) {
            return AcpReply::failure("authority_unavailable");
        }
        let admitted_task_id = parsed
            .get("taskId")
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|id| usable_id(id))
            .map(str::to_string);
        if let Some(admitted_project_id) = parsed
            .get("projectId")
            .or_else(|| parsed.pointer("/identity/projectId"))
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|id| is_valid_project_id(id))
        {
            self.bind_project_id(Some(admitted_project_id.to_string()));
        }
        let (cwd, raw_model, harness) = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            (
                rt.meta.cwd.clone(),
                rt.meta.model.clone(),
                rt.meta.harness.clone(),
            )
        };
        let hide_third_party_agy =
            harness == "agy" && self.harness_policy_for("agy").hide_third_party_agy_models;
        let cleared_hidden_claude =
            hide_third_party_agy && is_third_party_agy_model_id(&raw_model);
        let model = if cleared_hidden_claude {
            String::new()
        } else {
            raw_model
        };
        let created = match self.request(
            "session/new",
            json!({ "cwd": cwd, "mcpServers": [] }),
            self.session_new_timeout_for(&harness),
        ) {
            Ok(value) => value,
            Err(err) => {
                if err.reason == "auth_required" {
                    self.fail_with_rpc(&err);
                    return AcpReply::failure_with_detail(
                        "auth_required",
                        Some(&harness),
                        err.code,
                        err.message,
                    );
                }
                let Ok(rt) = self.shared.lock_runtime() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                if rt.meta.reason.as_deref() == Some("protocol_frame_too_large") {
                    return AcpReply::failure("protocol_frame_too_large");
                }
                return AcpReply::failure_with_detail(
                    &err.reason,
                    Some(&harness),
                    err.code,
                    err.message,
                );
            }
        };
        let acp_session_id = created
            .get("sessionId")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_string();
        if acp_session_id.is_empty() || acp_session_id.len() > 200 {
            return AcpReply::failure("harness_refused");
        }
        let Ok(mut outcome) = self.with_driver(&harness, |driver| {
            driver.post_create_session(
                &acp_session_id,
                &created,
                &model,
                &mut |method, params, timeout| {
                    self.request(method, params, timeout).map_err(|e| e.reason)
                },
            )
        }) else {
            return AcpReply::failure("harness_unsupported");
        };
        if outcome.config_options.is_empty() {
            outcome.config_options = parse_session_config_options(&created);
        }
        if agy_missing_non_claude_default(&harness, &model, &created, &outcome) {
            self.stop_child(Duration::from_secs(1));
            if let Ok(mut rt) = self.shared.lock_runtime() {
                rt.meta.ready = false;
                rt.meta.reason = Some("no_default_model".into());
            } else {
                return AcpReply::failure(HOST_STATE_POISONED);
            }
            return AcpReply::failure("no_default_model");
        }
        outcome.config_options =
            self.normalize_options_for_harness(&harness, &outcome.config_options);
        if hide_third_party_agy {
            outcome
                .advertised_models
                .retain(|choice| !is_third_party_agy_model_id(&choice.id));
        }
        let uses_modes = created.get("modes").and_then(Value::as_object).is_some();
        let initial_config_options = outcome.config_options.clone();
        let active_source = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            rt.meta.session_token = session.to_string();
            if !outcome.advertised_models.is_empty() {
                rt.meta.models = outcome.advertised_models;
            }
            if outcome.clear_selected_model || cleared_hidden_claude {
                rt.meta.model.clear();
            }
            let initial_selected_model = if !model.is_empty() && !outcome.clear_selected_model {
                Some(model.clone())
            } else {
                None
            };
            rt.threads.push(Thread {
                execution_id: execution_id.clone(),
                prior_execution_id: None,
                pending_continuity_handoff: None,
                acp_session_id,
                harness: harness.clone(),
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
                config_options: outcome.config_options,
                selected_model: initial_selected_model,
                selected_options: BTreeMap::new(),
                turn_index: 0,
                uses_modes,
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
            let source = rt.active_source;
            rt.thread_active_sources
                .insert(execution_id.clone(), source);
            if let Some(tid) = admitted_task_id {
                rt.thread_task_ids.insert(execution_id.clone(), tid);
            }
            source
        };
        {
            let Ok(mut policy_state) = self.shared.lock_policy() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            policy_state.thread_fallback_states.insert(
                execution_id.clone(),
                ThreadFallbackState {
                    visited_harnesses: BTreeSet::from([harness.clone()]),
                    last_k5_context_block: None,
                    rehydrated_from_index: false,
                },
            );
        }
        self.persist_thread_index_row(&execution_id);
        self.record(
            &execution_id,
            "session_started",
            json!({
                "label": "Session started",
                "status": "running",
                "harness": harness,
                "activeSource": active_source.as_str(),
            }),
        );
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": "waiting",
        }));
        if !initial_config_options.is_empty() {
            self.emit_config_options(&execution_id, &initial_config_options, "waiting");
        }
        AcpReply::success(Some(execution_id), &harness, "waiting")
    }

    pub fn prompt(self: &Arc<Self>, execution_id: &str, text: &str) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        if !usable_id(execution_id)
            || text.trim().is_empty()
            || text.len() > PROMPT_LIMIT
            || contains_reserved_host_context_delimiter(text)
        {
            return AcpReply::failure("invalid_input");
        }
        let initial_user_text = text.trim().to_string();
        enum PromptAcquire {
            Run {
                acp_session_id: String,
                thread_harness: String,
                is_first_prompt: bool,
                continuity_handoff: Option<String>,
                session_token: String,
                k5_timeout: Duration,
                needs_recovery: bool,
            },
            Queued {
                harness: String,
                queued_count: usize,
                queued_previews: Vec<String>,
            },
            Refused(AcpReply),
        }

        let acquire = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            let session_token = rt.meta.session_token.clone();
            let k5_timeout = rt.k5_context_timeout;
            let Some(thread_idx) = rt
                .threads
                .iter()
                .position(|thread| thread.execution_id == execution_id)
            else {
                return AcpReply::failure("unknown_thread");
            };
            if rt.threads[thread_idx].loading_session {
                PromptAcquire::Refused(AcpReply::failure("busy"))
            } else if rt
                .turn_states
                .get(execution_id)
                .is_some_and(|ts| ts.active.is_some())
            {
                // G5 (S step): Queue follow-up while a turn runs instead of returning "busy".
                let harness = rt.threads[thread_idx].harness.clone();
                let ts = rt
                    .turn_states
                    .entry(execution_id.to_string())
                    .or_default();
                if ts.queued_followups.len() >= MAX_QUEUED_FOLLOWUPS {
                    PromptAcquire::Refused(AcpReply::failure_for_thread(
                        execution_id.to_string(),
                        &harness,
                        "running",
                        "queue_full",
                    ))
                } else {
                    ts.queued_followups.push_back(initial_user_text.clone());
                    let queued_count = ts.queued_followups.len();
                    let queued_previews = queued_message_previews(&ts.queued_followups);
                    rt.threads[thread_idx].queued_prompts = queued_count;
                    PromptAcquire::Queued {
                        harness,
                        queued_count,
                        queued_previews,
                    }
                }
            } else if rt.threads[thread_idx].status == "running" {
                // Synthetic running state with no active turn loop to drain a queue.
                PromptAcquire::Refused(AcpReply::failure("busy"))
            } else {
                let thread = &mut rt.threads[thread_idx];
                let first = !thread.first_prompt_dispatched;
                thread.first_prompt_dispatched = true;
                let handoff = if first {
                    thread.pending_continuity_handoff.take()
                } else {
                    None
                };
                thread.status = "running".into();
                thread.pending_stop_reason = None;
                thread.watchdog_tripped = false;
                let sid = thread.acp_session_id.clone();
                let harness = thread.harness.clone();
                let needs_recovery =
                    begin_prompt_turn_in_rt(&mut rt, execution_id) || rt.meta.harness != harness;
                PromptAcquire::Run {
                    acp_session_id: sid,
                    thread_harness: harness,
                    is_first_prompt: first,
                    continuity_handoff: handoff,
                    session_token,
                    k5_timeout,
                    needs_recovery,
                }
            }
        };

        let (
            mut acp_session_id,
            mut thread_harness,
            mut is_first_prompt,
            mut continuity_handoff,
            session_token,
            k5_timeout,
            mut needs_recovery,
        ) = match acquire {
            PromptAcquire::Refused(reply) => return reply,
            PromptAcquire::Queued {
                harness,
                queued_count,
                queued_previews,
            } => {
                self.emit(json!({
                    "executionId": execution_id,
                    "kind": "queue",
                    "queuedPrompts": queued_count,
                    "queuedMessages": queued_previews,
                    "status": "running",
                }));
                return AcpReply::queued(execution_id.to_string(), &harness, queued_count);
            }
            PromptAcquire::Run {
                acp_session_id,
                thread_harness,
                is_first_prompt,
                continuity_handoff,
                session_token,
                k5_timeout,
                needs_recovery,
            } => (
                acp_session_id,
                thread_harness,
                is_first_prompt,
                continuity_handoff,
                session_token,
                k5_timeout,
                needs_recovery,
            ),
        };

        let mut turn_guard = ActiveTurnGuard::new(self, execution_id);
        let mut current_user_text = initial_user_text;

        loop {
            let mut recovery_error: Option<RpcError> = None;
            // Dogfood #4 fix: run session recovery (`ensure` + `session/resume` /
            // `session/load`) BEFORE pushing or emitting the new `"user"` prompt so
            // any history replayed during recovery renders before (not beneath) the
            // newest user message.
            if needs_recovery && !self.has_pre_write_user_cancel(execution_id) {
                self.emit(json!({
                    "executionId": execution_id,
                    "kind": "status",
                    "status": "running",
                }));
                match self.recover_session_after_kill(
                    execution_id,
                    &thread_harness,
                    &acp_session_id,
                ) {
                    Ok(recovered_sid) => acp_session_id = recovered_sid,
                    Err(err) => recovery_error = Some(err),
                }
            }
            if matches!(&recovery_error, Some(err) if err.reason == HOST_STATE_POISONED)
                || self.shared.is_poisoned()
            {
                return AcpReply::failure(HOST_STATE_POISONED);
            }
            let (turn_index, title_updated) = {
                let Ok(mut rt) = self.shared.lock_runtime() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                if let Some(thread) = rt
                    .threads
                    .iter_mut()
                    .find(|thread| thread.execution_id == execution_id)
                {
                    thread.unconsumed_user_prompt = Some(current_user_text.clone());
                    thread.consumed_prompt_message_id = None;
                    thread.turn_index = thread.turn_index.saturating_add(1);
                    let turn_index = thread.turn_index;
                    let title_updated = if thread.title == "New thread" {
                        thread.title =
                            sanitize_persisted_thread_title(&current_user_text, &thread.harness);
                        true
                    } else {
                        false
                    };
                    push_message_with_id(
                        &mut thread.messages,
                        "user",
                        &current_user_text,
                        None,
                        turn_index,
                    );
                    (turn_index, title_updated)
                } else {
                    (0, false)
                }
            };
            if title_updated {
                self.persist_thread_index_row(execution_id);
            }
            self.emit(json!({
                "executionId": execution_id,
                "kind": "message",
                "role": "user",
                "text": current_user_text,
                "status": "running",
                "turnIndex": turn_index,
            }));
            let mut prompt_blocks = Vec::with_capacity(3);
            let mut current_k5_block: Option<String> = None;
            if is_first_prompt {
                let authority = self.k5_authority();
                let attachment = fetch_first_prompt_k5_context(
                    &authority,
                    execution_id,
                    &session_token,
                    k5_timeout,
                );
                let handoff_summary = {
                    let Ok(mut rt) = self.shared.lock_runtime() else {
                        return AcpReply::failure(HOST_STATE_POISONED);
                    };
                    if let Some(thread) = rt
                        .threads
                        .iter_mut()
                        .find(|thread| thread.execution_id == execution_id)
                    {
                        thread.k5_attached = attachment.k5_attached;
                        thread.k5_capsule_id = attachment.capsule_id.clone();
                    }
                    rt.thread_handoff_summaries.get(execution_id).cloned()
                };
                self.emit(
                    attachment
                        .status_dto(execution_id)
                        .with_handoff(handoff_summary)
                        .emit_payload(),
                );
                if let Some(k5_block) = attachment.context_block {
                    current_k5_block = Some(k5_block.clone());
                    prompt_blocks.push(json!({ "type": "text", "text": k5_block }));
                }
                if let Some(ref handoff_block) = continuity_handoff {
                    prompt_blocks.push(json!({ "type": "text", "text": handoff_block }));
                }
                let Ok(mut policy_state) = self.shared.lock_policy() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                let entry = policy_state
                    .thread_fallback_states
                    .entry(execution_id.to_string())
                    .or_default();
                entry.visited_harnesses.insert(thread_harness.clone());
                entry.last_k5_context_block = current_k5_block.clone();
            } else {
                let Ok(policy_state) = self.shared.lock_policy() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                current_k5_block = policy_state
                    .thread_fallback_states
                    .get(execution_id)
                    .and_then(|s| s.last_k5_context_block.clone());
            }
            prompt_blocks.push(json!({ "type": "text", "text": current_user_text }));
            let prompt_outcome = if self.has_pre_write_user_cancel(execution_id) {
                PromptOutcome::UserCancelled
            } else if let Some(err) = recovery_error {
                if err.reason == HOST_STATE_POISONED {
                    PromptOutcome::Poisoned
                } else {
                    PromptOutcome::RpcError(err)
                }
            } else {
                self.run_prompt_with_watchdog(execution_id, &acp_session_id, prompt_blocks)
            };
            let mut is_user_stop = prompt_outcome.is_user_stop();
            let mut result = prompt_outcome.into_result().map_err(|err| {
                if err.reason == HOST_STATE_POISONED {
                    return err;
                }
                match self.shared.lock_runtime() {
                    Ok(rt) if rt.meta.reason.as_deref() == Some("protocol_frame_too_large") => {
                        RpcError::reason_only("protocol_frame_too_large")
                    }
                    Ok(_) => err,
                    Err(reason) => RpcError::reason_only(reason),
                }
            });
            self.disarm_grok_watchdog(execution_id);
            if matches!(&result, Err(err) if err.reason == HOST_STATE_POISONED)
                || self.shared.is_poisoned()
            {
                return AcpReply::failure(HOST_STATE_POISONED);
            }
            let (mut pending_stop, already_tripped) = {
                let Ok(mut rt) = self.shared.lock_runtime() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                if let Some(thread) = rt
                    .threads
                    .iter_mut()
                    .find(|thread| thread.execution_id == execution_id)
                {
                    (thread.pending_stop_reason.take(), thread.watchdog_tripped)
                } else {
                    (None, false)
                }
            };
            if already_tripped
                || matches!(&result, Err(err) if err.reason == "grok_not_honoring_permissions")
            {
                turn_guard.disarm();
                let reply = self.finalize_early_turn_exit(
                    execution_id,
                    "interrupted",
                    AcpReply::failure("grok_not_honoring_permissions"),
                );
                self.persist_thread_index_row(execution_id);
                return reply;
            }

            // G1: Classify `agy` quota / upstream errors reported as `end_turn` / `refusal`
            // strictly from per-turn failed-tool or explicit termination-prefix evidence
            // (never from ordinary reply text), producing `rate_limit` (+ `resetAt`) /
            // `provider_error` BEFORE auto-fallback runs so `rate_limit` triggers fallback.
            let mut turn_error_detail: Option<TurnErrorDetail> = None;
            if !is_user_stop
                && thread_harness == "agy"
                && let Ok(ref value) = result
            {
                let stop_reason = value
                    .get("stopReason")
                    .and_then(Value::as_str)
                    .or(pending_stop.as_deref())
                    .unwrap_or("end_turn");
                let evidence = {
                    let Ok(mut rt) = self.shared.lock_runtime() else {
                        return AcpReply::failure(HOST_STATE_POISONED);
                    };
                    rt.turn_states
                        .get_mut(execution_id)
                        .map(|ts| std::mem::take(&mut ts.agy_evidence))
                        .unwrap_or_default()
                };
                if let Some(failure) = classify_agy_turn_outcome(stop_reason, &evidence) {
                    if failure.thread_broken
                        && let Ok(mut rt) = self.shared.lock_runtime()
                    {
                        let ts = rt
                            .turn_states
                            .entry(execution_id.to_string())
                            .or_default();
                        ts.needs_session_recovery = true;
                        ts.force_new_session_on_recovery = true;
                    }
                    let detail = TurnErrorDetail::from_agy_failure(&failure);
                    result = Err(RpcError {
                        reason: failure.reason.to_string(),
                        code: None,
                        message: Some(failure.message),
                    });
                    turn_error_detail = Some(detail);
                }
            }

            // Guarded 1-hop ACP desk auto-fallback (`OQ-1`, `OQ-2`, `OQ-4`, `OQ-7` / v2.4 `H4`).
            // A user Stop is never eligible for auto-fallback.
            if !is_user_stop
                && let Err(ref err) = result
            {
                match self.try_auto_fallback_turn(
                    execution_id,
                    &thread_harness,
                    &err.reason,
                    &current_user_text,
                    current_k5_block.as_deref(),
                    continuity_handoff.as_deref(),
                ) {
                    FallbackAttemptOutcome::NotEligible => {}
                    FallbackAttemptOutcome::CancelledConsentRequired => {
                        turn_guard.disarm();
                        return self.finalize_early_turn_exit(
                            execution_id,
                            "interrupted",
                            AcpReply::failure("consent_required"),
                        );
                    }
                    FallbackAttemptOutcome::Poisoned => {
                        return AcpReply::failure(HOST_STATE_POISONED);
                    }
                    FallbackAttemptOutcome::Replayed {
                        to_harness,
                        outcome: replay_outcome,
                    } => {
                        thread_harness = to_harness;
                        is_user_stop = replay_outcome.is_user_stop();
                        result = replay_outcome.into_result();
                        turn_error_detail = None;
                        if matches!(&result, Err(e) if e.reason == HOST_STATE_POISONED)
                            || self.shared.is_poisoned()
                        {
                            return AcpReply::failure(HOST_STATE_POISONED);
                        }
                        let (next_pending_stop, post_evidence) = {
                            let Ok(mut rt) = self.shared.lock_runtime() else {
                                return AcpReply::failure(HOST_STATE_POISONED);
                            };
                            let stop = rt
                                .threads
                                .iter_mut()
                                .find(|t| t.execution_id == execution_id)
                                .and_then(|t| t.pending_stop_reason.take());
                            let ev = if !is_user_stop && thread_harness == "agy" && result.is_ok() {
                                rt.turn_states
                                    .get_mut(execution_id)
                                    .map(|ts| std::mem::take(&mut ts.agy_evidence))
                            } else {
                                None
                            };
                            (stop, ev)
                        };
                        pending_stop = next_pending_stop;
                        if !is_user_stop
                            && thread_harness == "agy"
                            && let Ok(ref value) = result
                            && let Some(evidence) = post_evidence
                        {
                            let stop_reason = value
                                .get("stopReason")
                                .and_then(Value::as_str)
                                .or(pending_stop.as_deref())
                                .unwrap_or("end_turn");
                            if let Some(failure) = classify_agy_turn_outcome(stop_reason, &evidence)
                            {
                                if failure.thread_broken
                                    && let Ok(mut rt) = self.shared.lock_runtime()
                                {
                                    let ts = rt
                                        .turn_states
                                        .entry(execution_id.to_string())
                                        .or_default();
                                    ts.needs_session_recovery = true;
                                    ts.force_new_session_on_recovery = true;
                                }
                                turn_error_detail =
                                    Some(TurnErrorDetail::from_agy_failure(&failure));
                                result = Err(RpcError {
                                    reason: failure.reason.to_string(),
                                    code: None,
                                    message: Some(failure.message),
                                });
                            }
                        }
                    }
                }
            }

            match self.finalize_prompt_turn_or_next(
                execution_id,
                &thread_harness,
                &result,
                turn_error_detail.as_ref(),
                pending_stop.as_deref(),
                is_user_stop,
            ) {
                TurnFinishStep::Done(reply) => {
                    turn_guard.disarm();
                    return reply;
                }
                TurnFinishStep::RunNextQueued {
                    next_user_text,
                    acp_session_id: next_sid,
                    thread_harness: next_harness,
                    needs_recovery: next_recovery,
                } => {
                    current_user_text = next_user_text;
                    acp_session_id = next_sid;
                    thread_harness = next_harness;
                    needs_recovery = next_recovery;
                    is_first_prompt = false;
                    continuity_handoff = None;
                }
            }
        }
    }

    pub fn interrupt(self: &Arc<Self>, execution_id: &str) -> AcpReply {
        self.interrupt_turn(execution_id)
    }
}
