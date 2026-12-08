// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Resumable thread listing, cold-restart `session/load` resume, and bounded
//! cross-harness continuation (`acp_continue_thread`).

use super::handoff_capsule::{
    build_handoff_capsule, derive_task_title_and_brief, extract_turns_from_messages,
    parse_lifecycle_decisions_json,
};
pub use super::handoff_capsule::{
    CONTINUITY_HANDOFF_FOOTER, CONTINUITY_HANDOFF_HEADER, MAX_CONTINUITY_HANDOFF_BYTES,
};
use super::integrations::claude::is_forbidden_claude_mode;
use super::integrations::driver_named;
use super::protocol::{clip, is_forbidden_control_or_format_char, normalize_workspace_path};
use super::provider_env::is_third_party_agy_model_id;
use super::thread_index::ResumableThreadRow;
use super::turn_watchdog::mark_all_threads_for_session_recovery_in_rt;
use super::{
    agy_missing_non_claude_default, config_option_value_ok, initial_model_for_harness,
    parse_config_option_dto, parse_session_config_options, usable_id, AcpReply, AcpRuntime,
    BoundedToolFact, ConfigOptionChoiceDto, ConfigOptionDto, ContinuityHandoffMetadata, Thread,
    ThreadFallbackState, TranscriptHold, HOST_STATE_POISONED,
};
use crate::settings_store::{is_valid_project_id, looks_like_raw_secret_token};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

pub fn is_continuity_handoff_echo(text: &str) -> bool {
    text.trim_start().starts_with(CONTINUITY_HANDOFF_HEADER)
}

/// Fold Unicode bracket and slash confusables to ASCII `[`, `]`, `/` so
/// hostile homoglyph delimiters (e.g. `［/Nous Continuity Handoff］`,
/// `[⁄Nous Continuity Handoff]`, `⟦/Nous Continuity Handoff⟧`,
/// `【/Nous Continuity Handoff】`) are detected and neutralized alongside ASCII.
pub(in crate::acp) fn fold_delimiter_confusable(ch: char) -> char {
    match ch {
        '\u{FF3B}' | '\u{27E6}' | '\u{3010}' | '\u{3014}' | '\u{3016}' | '\u{2772}'
        | '\u{2985}' | '\u{298B}' | '\u{298D}' | '\u{298F}' | '\u{2997}' | '\u{FE5D}'
        | '\u{FF62}' | '\u{300C}' | '\u{300E}' => '[',
        '\u{FF3D}' | '\u{27E7}' | '\u{3011}' | '\u{3015}' | '\u{3017}' | '\u{2773}'
        | '\u{2986}' | '\u{298C}' | '\u{298E}' | '\u{2990}' | '\u{2998}' | '\u{FE5E}'
        | '\u{FF63}' | '\u{300D}' | '\u{300F}' => ']',
        '\u{2044}' | '\u{2215}' | '\u{2571}' | '\u{29F8}' | '\u{FF0F}' | '\u{2AFD}' => '/',
        other => other,
    }
}

/// Returns true when `text` contains any reserved host-injected context marker
/// (`[Nous Continuity Handoff v1]`, `[/Nous Continuity Handoff]`,
/// `[Nous K5 Task Context v1]`, `[/Nous K5 Task Context]`).
///
/// Normalizes before matching: collapses Unicode whitespace (including `\t`,
/// `\r`, `\n`, `\u{00A0}`, `\u{2028}`, `\u{2029}`) to single ASCII spaces,
/// strips non-whitespace control/`Cf` format/zero-width/bidi characters, folds
/// Unicode bracket/slash confusables to ASCII `[`/`]`/`/`, folds case with
/// full Unicode `.to_lowercase()` (so e.g. `U+212A` folds to `k`), strips `\`
/// escapes preceding `[`, `/`, or `]`, and removes spaces immediately
/// following `[` or `/` or immediately preceding `]`.
pub fn contains_reserved_host_context_delimiter(text: &str) -> bool {
    let mut folded = String::with_capacity(text.len());
    let mut prev_space = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            if !prev_space {
                folded.push(' ');
                prev_space = true;
            }
            continue;
        }
        if is_forbidden_control_or_format_char(ch) {
            continue;
        }
        let ch = fold_delimiter_confusable(ch);
        for lower in ch.to_lowercase() {
            if lower.is_whitespace() {
                if !prev_space {
                    folded.push(' ');
                    prev_space = true;
                }
            } else if !is_forbidden_control_or_format_char(lower) {
                folded.push(lower);
                prev_space = false;
            }
        }
    }

    let chars: Vec<char> = folded.chars().collect();
    let mut normalized = String::with_capacity(folded.len());
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch == '\\' {
            let mut j = i + 1;
            while chars.get(j) == Some(&'\\') {
                j += 1;
            }
            if matches!(chars.get(j), Some('[' | '/' | ']')) {
                i = j;
                continue;
            }
        }
        if ch == ' ' && matches!(normalized.chars().last(), Some('[' | '/')) {
            i += 1;
            continue;
        }
        if ch == ']' && normalized.ends_with(' ') {
            normalized.pop();
        }
        normalized.push(ch);
        i += 1;
    }

    [
        "[nous continuity handoff",
        "[/nous continuity handoff",
        "[nous k5 task context",
        "[/nous k5 task context",
    ]
    .iter()
    .any(|marker| normalized.contains(marker))
}

fn is_sha40(value: &str) -> bool {
    let trimmed = value.trim();
    trimmed.len() == 40 && trimmed.bytes().all(|b| b.is_ascii_hexdigit())
}

fn has_handoff_secret_indicator(value: &str) -> bool {
    if looks_like_raw_secret_token(value) {
        return true;
    }
    let lower = value.to_ascii_lowercase();
    [
        "sk-",
        "sk_live",
        "sk_test",
        "xai-",
        "aiza",
        "ghp_",
        "glpat-",
        "bearer",
        "secret",
        "password",
        "api_key",
        "apikey",
        "access_token",
        "refresh_token",
        "auth_token",
        "client_secret",
        "private_key",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
}

pub(in crate::acp) fn sanitize_handoff_token(raw: &str, max_chars: usize) -> Option<String> {
    if raw.chars().any(is_forbidden_control_or_format_char)
        || contains_reserved_host_context_delimiter(raw)
    {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().any(char::is_whitespace)
        || has_handoff_secret_indicator(trimmed)
    {
        return None;
    }
    Some(clip(trimmed, max_chars))
}

fn map_bounded_tool_outcome(raw_status: &str) -> &'static str {
    match raw_status.trim().to_ascii_lowercase().as_str() {
        "completed" | "succeeded" | "ok" => "succeeded",
        "failed" | "error" => "failed",
        "declined" | "denied" => "declined",
        "stopped" | "cancelled" | "canceled" => "cancelled",
        "running" | "in_progress" | "inprogress" => "in_progress",
        _ => "unknown",
    }
}

fn sanitize_handoff_tool_target(raw: &str, cwd: &Path) -> Option<String> {
    if raw.chars().any(is_forbidden_control_or_format_char)
        || contains_reserved_host_context_delimiter(raw)
    {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || has_handoff_secret_indicator(trimmed) {
        return None;
    }
    if let Some(rel) = normalize_workspace_path(trimmed, cwd) {
        if !rel.chars().any(is_forbidden_control_or_format_char)
            && !contains_reserved_host_context_delimiter(&rel)
            && !has_handoff_secret_indicator(&rel)
        {
            return Some(rel);
        }
        return None;
    }
    if trimmed.len() <= 32
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed
            .chars()
            .any(|c| c.is_whitespace() || is_forbidden_control_or_format_char(c))
    {
        return Some(trimmed.to_string());
    }
    None
}

pub(in crate::acp) fn continuity_record_label(prior_execution_id: &str) -> String {
    let clean = prior_execution_id.trim();
    if clean.is_empty()
        || clean.chars().any(is_forbidden_control_or_format_char)
        || contains_reserved_host_context_delimiter(clean)
        || has_handoff_secret_indicator(clean)
    {
        return "Continued session".to_string();
    }
    let prefix = "Continue from ";
    let max_id_len = 60usize.saturating_sub(prefix.len());
    format!("{prefix}{}", clip(clean, max_id_len))
}

/// Build the bounded `[Nous Continuity Handoff v1]` capsule strictly capped at
/// `MAX_CONTINUITY_HANDOFF_BYTES` (`12_288` UTF-8 bytes).
#[cfg(test)]
pub(in crate::acp) fn build_continuity_handoff_block(meta: &ContinuityHandoffMetadata) -> String {
    build_handoff_capsule(meta).block
}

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

    fn collect_continuity_metadata(
        &self,
        prior_execution_id: &str,
        target_harness: &str,
        cwd: &Path,
    ) -> Result<Option<ContinuityHandoffMetadata>, &'static str> {
        {
            let rt = self.shared.lock_runtime()?;
            if let Some(prior) = rt
                .threads
                .iter()
                .find(|t| t.execution_id == prior_execution_id)
            {
                if driver_named(&prior.harness).is_err() {
                    return Ok(None);
                }
                let mut seen_paths = BTreeSet::new();
                let mut seen_edited_paths = BTreeSet::new();
                let mut touched_paths = Vec::new();
                let mut push_path = |raw_path: &str, raw_status: &str, is_changed: bool| {
                    if raw_path.chars().any(is_forbidden_control_or_format_char)
                        || contains_reserved_host_context_delimiter(raw_path)
                    {
                        return;
                    }
                    let Some(rel) = normalize_workspace_path(raw_path, cwd) else {
                        return;
                    };
                    if rel.chars().any(is_forbidden_control_or_format_char)
                        || contains_reserved_host_context_delimiter(&rel)
                        || has_handoff_secret_indicator(&rel)
                    {
                        return;
                    }
                    if is_changed {
                        seen_edited_paths.insert(rel.clone());
                    }
                    if touched_paths.len() >= 32 || !seen_paths.insert(rel.clone()) {
                        return;
                    }
                    let status = sanitize_handoff_token(raw_status, 16)
                        .unwrap_or_else(|| "touched".to_string());
                    touched_paths.push((rel, status));
                };
                for f in &prior.edited_files {
                    push_path(&f.path, &f.status, true);
                }
                for f in &prior.files {
                    let is_changed = !f.status.trim().eq_ignore_ascii_case("opened");
                    push_path(&f.path, &f.status, is_changed);
                }
                for f in &prior.opened_files {
                    push_path(&f.path, &f.status, false);
                }
                let edited_paths_count = seen_edited_paths.len();
                let start_idx = prior.tools.len().saturating_sub(8);
                let recent_tools = prior.tools[start_idx..]
                    .iter()
                    .map(|tool| BoundedToolFact {
                        category: sanitize_handoff_token(&tool.category, 16)
                            .unwrap_or_else(|| "other".to_string()),
                        name: sanitize_handoff_token(&tool.name, 24)
                            .unwrap_or_else(|| "tool".to_string()),
                        outcome: map_bounded_tool_outcome(&tool.status).to_string(),
                        target: sanitize_handoff_tool_target(&tool.target, cwd),
                    })
                    .collect();
                let task_id = rt.thread_task_ids.get(prior_execution_id).cloned();
                let (task_title, task_description) =
                    derive_task_title_and_brief(&prior.title, &prior.messages);
                let turns = extract_turns_from_messages(&prior.messages);
                let plan_items = prior.plan.clone();
                return Ok(Some(ContinuityHandoffMetadata {
                    prior_execution_id: prior_execution_id.to_string(),
                    from_harness: prior.harness.clone(),
                    to_harness: target_harness.to_string(),
                    base_sha: prior.base_sha.clone(),
                    head_sha: prior.head_sha.clone(),
                    touched_paths,
                    edited_paths_count,
                    recent_tools,
                    task_id,
                    task_title,
                    task_description,
                    turns,
                    plan_items,
                    decisions: None,
                }));
            }
        }

        let Some(indexed) = self
            .shared
            .thread_index
            .find_for_cwd(prior_execution_id, cwd)
        else {
            return Ok(None);
        };
        if driver_named(&indexed.harness).is_err() {
            return Ok(None);
        }
        let (task_title, task_description) = derive_task_title_and_brief(&indexed.title, &[]);
        Ok(Some(ContinuityHandoffMetadata {
            prior_execution_id: prior_execution_id.to_string(),
            from_harness: indexed.harness,
            to_harness: target_harness.to_string(),
            base_sha: indexed.base_sha,
            head_sha: indexed.head_sha,
            touched_paths: Vec::new(),
            edited_paths_count: 0,
            recent_tools: Vec::new(),
            task_id: None,
            task_title,
            task_description,
            turns: Vec::new(),
            plan_items: Vec::new(),
            decisions: None,
        }))
    }

    /// Continue a prior thread onto a target ACP harness (`acp_continue_thread`).
    ///
    /// Because ACP `sessionId`s are harness-private, this opens a fresh admitted
    /// execution on `target_harness` linked to `prior_execution_id`, queues a
    /// bounded `[Nous Continuity Handoff v1]` capsule (`<= 12 KiB`,
    /// `MAX_CONTINUITY_HANDOFF_BYTES`) carrying task context, prior-turn excerpts
    /// (user prompts + final assistant replies), active/STALE decisions, open
    /// items, touched paths, and recent tools for the first prompt alongside K5
    /// start-context, and records `host:session:started` plus continuity lineage
    /// into `nous_events`. Semantic prior-turn/task/open-item prose stays
    /// Channel-1 RAM-only; `nous_events` and `acp-thread-index.json` remain
    /// metadata-only (zero raw prompts or transcripts persisted).
    pub fn continue_thread(
        self: &Arc<Self>,
        prior_execution_id: &str,
        target_harness: &str,
        session: Option<&str>,
    ) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        let prior_id = prior_execution_id.trim();
        let target = target_harness.trim();
        if !usable_id(prior_id) {
            return AcpReply::failure("invalid_input");
        }
        if driver_named(target).is_err() {
            return AcpReply::failure("harness_unsupported");
        }
        let explicit_session = match session.map(str::trim).filter(|s| !s.is_empty()) {
            Some(tok) if usable_id(tok) => Some(tok.to_string()),
            Some(_) => return AcpReply::failure("invalid_input"),
            None => None,
        };
        let (any_busy, cwd, k5_timeout) = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            (
                rt.threads
                    .iter()
                    .any(|t| t.status == "running" || t.loading_session),
                rt.meta.cwd.clone(),
                rt.k5_context_timeout,
            )
        };
        if any_busy {
            return AcpReply::failure("busy");
        }

        let mut handoff_meta = match self.collect_continuity_metadata(prior_id, target, &cwd) {
            Ok(Some(meta)) => meta,
            Ok(None) => return AcpReply::failure("unknown_thread"),
            Err(reason) => return AcpReply::failure(reason),
        };

        let session_token = if let Some(tok) = explicit_session {
            tok
        } else {
            let existing = self.session_token();
            if !existing.is_empty() {
                existing
            } else {
                let _ = self.bootstrap_session("");
                self.session_token()
            }
        };
        if !usable_id(&session_token) {
            return AcpReply::failure("authority_unavailable");
        }

        let needs_switch = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            rt.meta.harness != target
        };
        if needs_switch {
            self.stop_child(Duration::from_secs(2));
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            mark_all_threads_for_session_recovery_in_rt(&mut rt);
            rt.meta.harness = target.to_string();
            rt.meta.model = initial_model_for_harness(target);
            if target == "agy" && is_third_party_agy_model_id(&rt.meta.model) {
                rt.meta.model.clear();
            }
            rt.meta.models.clear();
            rt.meta.ready = false;
            rt.meta.reason = None;
            rt.meta.error_code = None;
            rt.meta.error_message = None;
        } else if target == "agy" {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            if is_third_party_agy_model_id(&rt.meta.model) {
                rt.meta.model.clear();
            }
        }

        if let Err(err) = self.ensure() {
            return AcpReply::failure_with_detail(
                &err.reason,
                Some(target),
                err.code,
                err.message,
            );
        }

        let (status, body) = match self.admission_authority().start_session(&session_token) {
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
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if !usable_id(&execution_id) || execution_id == prior_id {
            return AcpReply::failure("authority_unavailable");
        }
        let admitted_task_id = parsed
            .get("taskId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| usable_id(id))
            .map(str::to_string);
        if handoff_meta.task_id.is_none() {
            handoff_meta.task_id = admitted_task_id.clone();
        }
        let admitted_project_id: Option<String> = parsed
            .get("projectId")
            .or_else(|| parsed.pointer("/identity/projectId"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| is_valid_project_id(id))
            .map(str::to_string);
        if let Some(ref project_id) = admitted_project_id {
            self.bind_project_id(Some(project_id.clone()));
        }

        let (cwd, model, harness) = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            (
                rt.meta.cwd.clone(),
                rt.meta.model.clone(),
                rt.meta.harness.clone(),
            )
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
            .and_then(Value::as_str)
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
        if harness == "agy" && self.harness_policy_for("agy").hide_third_party_agy_models {
            outcome
                .advertised_models
                .retain(|choice| !is_third_party_agy_model_id(&choice.id));
        }

        let bound_project_id = self.bound_project_id();
        handoff_meta.decisions = self
            .admission_authority()
            .read_lifecycle_decisions_with_timeout(&session_token, k5_timeout)
            .ok()
            .and_then(|val| {
                if admitted_project_id.is_none()
                    && let Some(ref bound) = bound_project_id
                {
                    let pid = val.get("projectId").and_then(Value::as_str);
                    let pslug = val.get("projectSlug").and_then(Value::as_str);
                    if pid != Some(bound.as_str()) && pslug != Some(bound.as_str()) {
                        return None;
                    }
                }
                parse_lifecycle_decisions_json(&val, admitted_project_id.as_deref())
            });

        let built_capsule = build_handoff_capsule(&handoff_meta);
        let handoff_summary = built_capsule.summary;
        let uses_modes = created.get("modes").and_then(Value::as_object).is_some();
        let initial_config_options = outcome.config_options.clone();
        let active_source = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            rt.meta.session_token = session_token;
            if !outcome.advertised_models.is_empty() {
                rt.meta.models = outcome.advertised_models;
            }
            if outcome.clear_selected_model {
                rt.meta.model.clear();
            }
            let initial_selected_model = if !model.is_empty() && !outcome.clear_selected_model {
                Some(model.clone())
            } else {
                None
            };
            rt.threads.push(Thread {
                execution_id: execution_id.clone(),
                prior_execution_id: Some(prior_id.to_string()),
                pending_continuity_handoff: Some(built_capsule.block),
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
                base_sha: handoff_meta.base_sha.clone(),
                head_sha: handoff_meta.head_sha.clone(),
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
            rt.thread_handoff_summaries
                .insert(execution_id.clone(), handoff_summary.clone());
            if let Some(tid) = admitted_task_id {
                rt.thread_task_ids.insert(execution_id.clone(), tid);
            }
            source
        };
        {
            let Ok(mut policy) = self.shared.lock_policy() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            policy.thread_fallback_states.insert(
                execution_id.clone(),
                ThreadFallbackState {
                    visited_harnesses: BTreeSet::from([harness.clone()]),
                    last_k5_context_block: None,
                    rehydrated_from_index: false,
                },
            );
        }
        self.persist_thread_index_row(&execution_id);

        let mut record_body = json!({
            "label": continuity_record_label(prior_id),
            "status": "running",
            "harness": harness,
            "fromHarness": handoff_meta.from_harness,
            "toHarness": harness,
            "activeSource": active_source.as_str(),
        });
        if let Some(ref base) = handoff_meta.base_sha
            && is_sha40(base) {
                record_body["baseSha"] = json!(base.trim().to_ascii_lowercase());
            }
        if let Some(ref head) = handoff_meta.head_sha
            && is_sha40(head) {
                record_body["headSha"] = json!(head.trim().to_ascii_lowercase());
            }
        if handoff_meta.edited_paths_count > 0 {
            record_body["filesChangedCount"] =
                json!(handoff_meta.edited_paths_count.min(10_000));
        }
        self.record(&execution_id, "session_started", record_body);

        self.emit(json!({
            "executionId": execution_id,
            "kind": "thread_continued",
            "priorExecutionId": prior_id,
            "fromHarness": handoff_meta.from_harness,
            "toHarness": harness,
            "activeSource": active_source.as_str(),
            "status": "waiting",
            "handoff": handoff_summary,
        }));
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": "waiting",
        }));
        if !initial_config_options.is_empty() {
            self.emit_config_options(&execution_id, &initial_config_options, "waiting");
        }
        AcpReply::continued(execution_id, prior_id.to_string(), &harness, "waiting")
    }
}
