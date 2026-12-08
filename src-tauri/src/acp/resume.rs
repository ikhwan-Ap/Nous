// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Resumable thread listing and cold-restart same-harness `session/resume` /
//! `session/load` restoration. Cross-harness continuation lives in
//! `continue_thread.rs`.

use super::integrations::claude::is_forbidden_claude_mode;
use super::protocol::clip;
use super::provider_env::is_third_party_agy_model_id;
use super::thread_index::ResumableThreadRow;
use super::turn_watchdog::mark_all_threads_for_session_recovery_in_rt;
use super::{
    config_option_value_ok, initial_model_for_harness, parse_config_option_dto,
    parse_session_config_options, usable_id, AcpReply, AcpRuntime, ConfigOptionChoiceDto,
    ConfigOptionDto, Thread, ThreadFallbackState, TranscriptHold, HOST_STATE_POISONED,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::time::Duration;

/// Only an explicit replay-idle marker closes the window early. A historical
/// `state_update` of `idle` is part of a multi-turn replay and must not.
pub(in crate::acp) fn session_load_replay_went_idle(update: &Value) -> bool {
    update
        .pointer("/_meta/t3SessionLoadReady")
        .and_then(Value::as_str)
        == Some("replay_idle")
}

/// Merge `configOptions` returned by `session/resume` or `session/load` onto
/// existing thread options without dropping prior mode state when absent
/// (T3 #50263).
pub(in crate::acp) fn merge_resumed_config_options(
    existing: &[ConfigOptionDto],
    incoming: Vec<ConfigOptionDto>,
) -> Vec<ConfigOptionDto> {
    if incoming.is_empty() {
        return existing.to_vec();
    }
    let mut merged = incoming;
    if !merged.iter().any(|opt| opt.id == "mode")
        && let Some(prev_mode) = existing.iter().find(|opt| opt.id == "mode")
    {
        merged.push(prev_mode.clone());
    }
    merged
}

impl AcpRuntime {
    pub fn list_resumable(&self) -> Vec<ResumableThreadRow> {
        if self.shared.is_poisoned() {
            return Vec::new();
        }
        let Ok(rt) = self.shared.lock_runtime() else {
            return Vec::new();
        };
        let cwd = rt.meta.cwd.clone();
        drop(rt);
        self.shared.thread_index.list_for_cwd(&cwd)
    }

    fn finish_session_load(
        &self,
        execution_id: &str,
        succeeded: bool,
        prior: TranscriptHold,
    ) -> Result<(), &'static str> {
        let mut rt = self.shared.lock_runtime()?;
        let Some(thread) = rt
            .threads
            .iter_mut()
            .find(|thread| thread.execution_id == execution_id)
        else {
            return Ok(());
        };
        thread.loading_session = false;
        if succeeded {
            thread.status = "waiting".into();
            return Ok(());
        }
        thread.messages = prior.messages;
        thread.agent_bytes = prior.agent_bytes;
        thread.consumed_prompt_message_id = prior.consumed_prompt_message_id;
        thread.unconsumed_user_prompt = prior.unconsumed_user_prompt;
        thread.turn_index = prior.turn_index;
        Ok(())
    }

    fn merge_set_option_response_into(
        parsed_opts: &mut Vec<ConfigOptionDto>,
        rpc_value: &Value,
        config_id: &str,
        value: &str,
    ) {
        if let Some(arr) = rpc_value.get("configOptions").and_then(Value::as_array) {
            let parsed: Vec<ConfigOptionDto> = arr
                .iter()
                .take(16)
                .filter_map(parse_config_option_dto)
                .collect();
            if !parsed.is_empty() {
                *parsed_opts = parsed;
            }
        }
        if let Some(opt) = parsed_opts.iter_mut().find(|opt| opt.id == config_id) {
            opt.current_value = Some(value.to_string());
        } else {
            parsed_opts.push(ConfigOptionDto {
                id: config_id.to_string(),
                label: match config_id {
                    "model" => "Model".into(),
                    "mode" => "Mode".into(),
                    other => clip(other, 80),
                },
                category: clip(config_id, 40),
                kind: "select".into(),
                current_value: Some(value.to_string()),
                options: vec![ConfigOptionChoiceDto {
                    id: value.to_string(),
                    label: clip(value, 80),
                    description: None,
                }],
            });
        }
    }

    /// Re-apply locally persisted `selected_model` and `selected_options` after
    /// `session/load` via `session/set_config_option` (or `session/set_mode`
    /// when `config_id == "mode"` and the session uses ACP `modes`).
    ///
    /// Respects driver model validation, OQ-2 `agy` third-party model hiding,
    /// and US-25 `claude-code` forbidden mode guards. Best-effort on RPC
    /// rejection (never aborts a successful `session/load` unless host state is
    /// poisoned).
    pub(in crate::acp) fn reapply_persisted_thread_options(
        self: &Arc<Self>,
        acp_session_id: &str,
        thread_harness: &str,
        uses_modes: bool,
        stored_model: Option<&str>,
        stored_options: &BTreeMap<String, String>,
        parsed_opts: &mut Vec<ConfigOptionDto>,
    ) -> Result<Option<String>, &'static str> {
        let mut applied_model: Option<String> = None;

        let desired_model = stored_model
            .or_else(|| stored_options.get("model").map(String::as_str))
            .map(str::trim)
            .filter(|m| !m.is_empty() && config_option_value_ok(m));

        if let Some(model_val) = desired_model {
            let driver_ok = self
                .with_driver(thread_harness, |driver| driver.accept_model(model_val))
                .unwrap_or(false);
            let hidden_third_party = thread_harness == "agy"
                && is_third_party_agy_model_id(model_val)
                && self.harness_policy_for("agy").hide_third_party_agy_models;
            let listed_ok = parsed_opts
                .iter()
                .find(|opt| opt.id == "model" || opt.category == "model")
                .is_none_or(|opt| {
                    opt.options.is_empty() || opt.options.iter().any(|c| c.id == model_val)
                });
            if driver_ok && !hidden_third_party && listed_ok {
                let already_current = parsed_opts
                    .iter()
                    .find(|opt| opt.id == "model" || opt.category == "model")
                    .and_then(|opt| opt.current_value.as_deref())
                    == Some(model_val);
                if already_current {
                    applied_model = Some(model_val.to_string());
                } else {
                    match self.request(
                        "session/set_config_option",
                        json!({
                            "sessionId": acp_session_id,
                            "configId": "model",
                            "value": model_val,
                        }),
                        Duration::from_secs(15),
                    ) {
                        Ok(resp) => {
                            Self::merge_set_option_response_into(
                                parsed_opts,
                                &resp,
                                "model",
                                model_val,
                            );
                            applied_model = Some(model_val.to_string());
                        }
                        Err(err) if err.reason == HOST_STATE_POISONED => {
                            return Err(HOST_STATE_POISONED);
                        }
                        Err(_) => {}
                    }
                }
            }
        }

        for (config_id, value) in stored_options {
            if config_id == "model" {
                continue;
            }
            if !usable_id(config_id) || !config_option_value_ok(value) {
                continue;
            }
            if thread_harness == "claude-code"
                && config_id == "mode"
                && is_forbidden_claude_mode(value)
            {
                continue;
            }
            let listed_ok = parsed_opts
                .iter()
                .find(|opt| opt.id == *config_id)
                .is_none_or(|opt| {
                    opt.options.is_empty() || opt.options.iter().any(|c| c.id == *value)
                });
            if !listed_ok {
                continue;
            }
            let already_current = parsed_opts
                .iter()
                .find(|opt| opt.id == *config_id)
                .and_then(|opt| opt.current_value.as_deref())
                == Some(value.as_str());
            if already_current {
                continue;
            }
            let rpc_result = if config_id == "mode" && uses_modes {
                self.request(
                    "session/set_mode",
                    json!({
                        "sessionId": acp_session_id,
                        "modeId": value,
                    }),
                    Duration::from_secs(15),
                )
            } else {
                self.request(
                    "session/set_config_option",
                    json!({
                        "sessionId": acp_session_id,
                        "configId": config_id,
                        "value": value,
                    }),
                    Duration::from_secs(15),
                )
            };
            match rpc_result {
                Ok(resp) => {
                    Self::merge_set_option_response_into(parsed_opts, &resp, config_id, value);
                }
                Err(err) if err.reason == HOST_STATE_POISONED => {
                    return Err(HOST_STATE_POISONED);
                }
                Err(_) => {}
            }
        }

        Ok(applied_model)
    }

    pub fn resume(self: &Arc<Self>, execution_id: &str) -> AcpReply {
        self.resume_with_session(execution_id, None)
    }

    pub fn resume_with_session(
        self: &Arc<Self>,
        execution_id: &str,
        session: Option<&str>,
    ) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        if let Some(tok) = session.map(str::trim).filter(|s| !s.is_empty()) {
            if !usable_id(tok) {
                return AcpReply::failure("invalid_input");
            }
            if !self.bind_session_token(tok) {
                return AcpReply::failure(HOST_STATE_POISONED);
            }
        }
        let (existing_harness, cwd) = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            (
                rt.threads
                    .iter()
                    .find(|t| t.execution_id == execution_id)
                    .map(|t| t.harness.clone()),
                rt.meta.cwd.clone(),
            )
        };
        let in_ram = existing_harness.is_some();

        let mut inserted_from_index = false;
        if !in_ram {
            let Some(indexed) = self.shared.thread_index.find_for_cwd(execution_id, &cwd) else {
                return AcpReply::failure("unknown_thread");
            };
            let (any_running, needs_switch) = {
                let Ok(rt) = self.shared.lock_runtime() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                (
                    rt.threads
                        .iter()
                        .any(|t| t.status == "running" || t.loading_session),
                    rt.meta.harness != indexed.harness,
                )
            };
            if any_running {
                return AcpReply::failure("busy");
            }
            if needs_switch {
                self.stop_child(Duration::from_secs(2));
                let Ok(mut rt) = self.shared.lock_runtime() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                mark_all_threads_for_session_recovery_in_rt(&mut rt);
                rt.meta.harness = indexed.harness.clone();
                rt.meta.model = initial_model_for_harness(&indexed.harness);
                if indexed.harness == "agy" && is_third_party_agy_model_id(&rt.meta.model) {
                    rt.meta.model.clear();
                }
                rt.meta.models.clear();
                rt.meta.ready = false;
                rt.meta.reason = None;
                rt.meta.error_code = None;
                rt.meta.error_message = None;
            }
            if let Err(err) = self.ensure() {
                return AcpReply::failure_with_detail(
                    &err.reason,
                    Some(&indexed.harness),
                    err.code,
                    err.message,
                );
            }
            {
                let Ok(mut rt) = self.shared.lock_runtime() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                rt.threads.push(Thread {
                    execution_id: indexed.execution_id.clone(),
                    prior_execution_id: None,
                    pending_continuity_handoff: None,
                    acp_session_id: indexed.acp_session_id.clone(),
                    harness: indexed.harness.clone(),
                    title: indexed.title.clone(),
                    status: "waiting".into(),
                    messages: Vec::new(),
                    tools: Vec::new(),
                    plan: Vec::new(),
                    files: Vec::new(),
                    opened_files: Vec::new(),
                    edited_files: Vec::new(),
                    base_sha: indexed.base_sha.clone(),
                    head_sha: indexed.head_sha.clone(),
                    thinking_active: false,
                    thinking_ms: 0,
                    thinking_started_at: None,
                    config_options: Vec::new(),
                    selected_model: indexed.selected_model.clone(),
                    selected_options: indexed.selected_options.clone(),
                    turn_index: 0,
                    uses_modes: false,
                    first_prompt_dispatched: true,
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
            {
                let Ok(mut policy) = self.shared.lock_policy() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                policy.thread_fallback_states.insert(
                    execution_id.to_string(),
                    ThreadFallbackState {
                        visited_harnesses: BTreeSet::from([indexed.harness]),
                        last_k5_context_block: None,
                        rehydrated_from_index: true,
                    },
                );
            }
            inserted_from_index = true;
        } else {
            if let Some(ref target_harness) = existing_harness {
                let (any_running, needs_switch) = {
                    let Ok(rt) = self.shared.lock_runtime() else {
                        return AcpReply::failure(HOST_STATE_POISONED);
                    };
                    (
                        rt.threads
                            .iter()
                            .any(|t| t.status == "running" || t.loading_session),
                        rt.meta.harness != *target_harness,
                    )
                };
                if needs_switch {
                    if any_running {
                        return AcpReply::failure("busy");
                    }
                    self.stop_child(Duration::from_secs(2));
                    let Ok(mut rt) = self.shared.lock_runtime() else {
                        return AcpReply::failure(HOST_STATE_POISONED);
                    };
                    mark_all_threads_for_session_recovery_in_rt(&mut rt);
                    rt.meta.harness = target_harness.clone();
                    rt.meta.model = initial_model_for_harness(target_harness);
                    if target_harness == "agy" && is_third_party_agy_model_id(&rt.meta.model) {
                        rt.meta.model.clear();
                    }
                    rt.meta.models.clear();
                    rt.meta.ready = false;
                    rt.meta.reason = None;
                    rt.meta.error_code = None;
                    rt.meta.error_message = None;
                }
            }
            if let Err(err) = self.ensure() {
                return AcpReply::failure_with_detail(
                    &err.reason,
                    existing_harness.as_deref(),
                    err.code,
                    err.message,
                );
            }
        }

        let (
            acp_session_id,
            thread_harness,
            cwd,
            stored_model,
            stored_options,
            prior_uses_modes,
            supports_resume,
            supports_load,
        ) = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            let cwd = rt.meta.cwd.clone();
            let supports_resume = rt.agent_supports_session_resume;
            let supports_load = rt.agent_supports_load_session;
            let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            else {
                return AcpReply::failure("unknown_thread");
            };
            if thread.status == "running" || thread.loading_session {
                return AcpReply::failure("busy");
            }
            thread.loading_session = true;
            (
                thread.acp_session_id.clone(),
                thread.harness.clone(),
                cwd,
                thread.selected_model.clone(),
                thread.selected_options.clone(),
                thread.uses_modes,
                supports_resume,
                supports_load,
            )
        };
        self.disarm_grok_watchdog(execution_id);
        {
            let Ok(mut policy) = self.shared.lock_policy() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            policy.thread_grants.clear_execution(execution_id);
        }

        // G7: Prefer `session/resume` over `session/load` when advertised by a
        // harness that prefers resume (e.g. `agy`, avoiding history replay) or
        // when `loadSession` is not advertised (matches T3 `AcpSessionRuntime`).
        // Fall back to `session/load` if `session/resume` fails with a non-auth,
        // non-poisoned error.
        let driver_prefers_resume = self
            .with_driver(&thread_harness, |driver| driver.prefer_session_resume())
            .unwrap_or(false);
        let try_resume_first = supports_resume && (driver_prefers_resume || !supports_load);
        let mut loaded = if try_resume_first {
            Some(self.request(
                "session/resume",
                json!({ "sessionId": acp_session_id, "cwd": cwd, "mcpServers": [] }),
                self.session_load_timeout_for(&thread_harness),
            ))
        } else {
            None
        };

        let should_fallback_to_load = match &loaded {
            None => true,
            Some(Ok(_)) => false,
            Some(Err(err)) => {
                err.reason != HOST_STATE_POISONED && err.reason != "auth_required"
            }
        };

        if should_fallback_to_load {
            let prior = {
                let Ok(mut rt) = self.shared.lock_runtime() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                if let Some(thread) = rt
                    .threads
                    .iter_mut()
                    .find(|thread| thread.execution_id == execution_id)
                {
                    TranscriptHold {
                        messages: std::mem::take(&mut thread.messages),
                        agent_bytes: std::mem::replace(&mut thread.agent_bytes, 0),
                        consumed_prompt_message_id: thread.consumed_prompt_message_id.take(),
                        unconsumed_user_prompt: thread.unconsumed_user_prompt.take(),
                        turn_index: std::mem::replace(&mut thread.turn_index, 0),
                    }
                } else {
                    TranscriptHold {
                        messages: Vec::new(),
                        agent_bytes: 0,
                        consumed_prompt_message_id: None,
                        unconsumed_user_prompt: None,
                        turn_index: 0,
                    }
                }
            };
            let load_result = self.request(
                "session/load",
                json!({ "sessionId": acp_session_id, "cwd": cwd, "mcpServers": [] }),
                self.session_load_timeout_for(&thread_harness),
            );
            let succeeded = load_result.is_ok();
            if self
                .finish_session_load(execution_id, succeeded, prior)
                .is_err()
            {
                return AcpReply::failure(HOST_STATE_POISONED);
            }
            loaded = Some(load_result);
        } else {
            let succeeded = loaded.as_ref().is_some_and(Result::is_ok);
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            if let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            {
                thread.loading_session = false;
                if succeeded {
                    thread.status = "waiting".into();
                }
            }
        }

        let loaded = loaded.expect("resume or load must execute");
        if let Err(ref err) = loaded {
            if err.reason == HOST_STATE_POISONED || self.shared.is_poisoned() {
                return AcpReply::failure(HOST_STATE_POISONED);
            }
            if inserted_from_index {
                if let Ok(mut rt) = self.shared.lock_runtime() {
                    rt.threads.retain(|t| t.execution_id != execution_id);
                } else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                }
            }
            if err.reason == "auth_required" {
                self.fail_with_rpc(err);
                return AcpReply::failure_with_detail(
                    "auth_required",
                    Some(&thread_harness),
                    err.code,
                    err.message.clone(),
                );
            }
            return AcpReply::failure_with_detail(
                "resume_unavailable",
                Some(&thread_harness),
                err.code,
                err.message.clone(),
            );
        }
        let mut emitted_options: Vec<ConfigOptionDto> = Vec::new();
        if let Ok(ref loaded_val) = loaded {
            let mut parsed_opts = parse_session_config_options(loaded_val);
            let _ = self.with_driver(&thread_harness, |driver| {
                driver.post_load_session(
                    &acp_session_id,
                    loaded_val,
                    &mut parsed_opts,
                    &mut |method, params, timeout| {
                        self.request(method, params, timeout).map_err(|e| e.reason)
                    },
                );
            });
            let uses_modes = loaded_val.get("modes").and_then(Value::as_object).is_some()
                || prior_uses_modes;
            let applied_model = match self.reapply_persisted_thread_options(
                &acp_session_id,
                &thread_harness,
                uses_modes,
                stored_model.as_deref(),
                &stored_options,
                &mut parsed_opts,
            ) {
                Ok(model) => model,
                Err(reason) => return AcpReply::failure(reason),
            };
            if !parsed_opts.is_empty() || uses_modes || applied_model.is_some() {
                let normalized = self.normalize_options_for_harness(&thread_harness, &parsed_opts);
                let Ok(mut rt) = self.shared.lock_runtime() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                if let Some(ref model_val) = applied_model
                    && rt.meta.harness == thread_harness {
                        rt.meta.model = model_val.clone();
                    }
                if let Some(thread) = rt
                    .threads
                    .iter_mut()
                    .find(|t| t.execution_id == execution_id)
                {
                    if !normalized.is_empty() {
                        let merged =
                            merge_resumed_config_options(&thread.config_options, normalized);
                        thread.config_options = merged.clone();
                        emitted_options = merged;
                    }
                    if uses_modes {
                        thread.uses_modes = true;
                    }
                }
            }
        }
        if self.session_token().is_empty() {
            let _ = self.bootstrap_session("");
        }
        let (active_source, restored_title) = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            let source = rt.active_source;
            rt.thread_active_sources
                .insert(execution_id.to_string(), source);
            let title = rt
                .threads
                .iter()
                .find(|t| t.execution_id == execution_id)
                .map(|t| t.title.clone());
            (source, title)
        };
        self.clear_session_recovery_flag(execution_id);
        self.persist_thread_index_row(execution_id);
        self.record(
            execution_id,
            "session_resumed",
            json!({
                "label": "Session resumed",
                "status": "waiting",
                "harness": thread_harness.clone(),
                "activeSource": active_source.as_str(),
            }),
        );
        if inserted_from_index
            && let Some(title) = restored_title {
                self.emit(json!({
                    "executionId": execution_id,
                    "kind": "title",
                    "title": title,
                }));
            }
        if !emitted_options.is_empty() {
            self.emit_config_options(execution_id, &emitted_options, "waiting");
        }
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": "waiting",
        }));
        AcpReply::success(Some(execution_id.to_string()), &thread_harness, "waiting")
    }
}
