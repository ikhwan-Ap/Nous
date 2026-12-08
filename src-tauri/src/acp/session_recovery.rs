// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Bounded cancel-then-kill child recovery and clean ACP session restoration
//! (`session/resume` -> `session/load` -> `session/new` fallback).

use super::protocol::RpcError;
use super::provider_env::is_third_party_agy_model_id;
use super::resume::merge_resumed_config_options;
use super::turn_watchdog::mark_all_threads_for_session_recovery_in_rt;
use super::{
    agy_missing_non_claude_default, initial_model_for_harness, parse_session_config_options,
    AcpRuntime, ConfigOptionDto, HOST_STATE_POISONED,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

impl AcpRuntime {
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
}
