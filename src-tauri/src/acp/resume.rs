// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Resumable thread listing, cold-restart `session/load` resume, and bounded
//! cross-harness continuation (`acp_continue_thread`).

use super::harnesses::driver_named;
use super::protocol::{clip, is_forbidden_control_or_format_char, normalize_workspace_path};
use super::provider_env::is_third_party_agy_model_id;
use super::thread_index::ResumableThreadRow;
use super::{
    agy_missing_non_claude_default, initial_model_for_harness, parse_session_config_options,
    usable_id, AcpReply, AcpRuntime, BoundedToolFact, ContinuityHandoffMetadata, Thread,
    ThreadFallbackState, TranscriptHold, HOST_STATE_POISONED,
};
use crate::settings_store::{is_valid_project_id, looks_like_raw_secret_token};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

pub const CONTINUITY_HANDOFF_HEADER: &str = "[Nous Continuity Handoff v1]";
pub const CONTINUITY_HANDOFF_FOOTER: &str = "[/Nous Continuity Handoff]";
/// Hard UTF-8 byte ceiling (`2 KiB`) for the metadata-only cross-harness continuity handoff block.
pub const MAX_CONTINUITY_HANDOFF_BYTES: usize = 2 * 1024;

pub fn is_continuity_handoff_echo(text: &str) -> bool {
    text.trim_start().starts_with(CONTINUITY_HANDOFF_HEADER)
}

/// Returns true when `text` contains any reserved host-injected context marker
/// (`[Nous Continuity Handoff v1]`, `[/Nous Continuity Handoff]`,
/// `[Nous K5 Task Context v1]`, `[/Nous K5 Task Context]`).
///
/// Normalizes before matching: collapses Unicode whitespace (including `\t`,
/// `\r`, `\n`, `\u{00A0}`, `\u{2028}`, `\u{2029}`) to single ASCII spaces,
/// strips non-whitespace control/`Cf` format/zero-width/bidi characters, folds
/// case with full Unicode `.to_lowercase()` (so e.g. `U+212A` folds to `k`),
/// strips `\` escapes preceding `[`, `/`, or `]`, and removes spaces
/// immediately following `[` or `/`.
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

fn is_sha_hex(value: &str) -> bool {
    let trimmed = value.trim();
    (7..=40).contains(&trimmed.len()) && trimmed.bytes().all(|b| b.is_ascii_hexdigit())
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

/// Build the metadata-only `[Nous Continuity Handoff v1]` block strictly capped at
/// `MAX_CONTINUITY_HANDOFF_BYTES` (`2_048` UTF-8 bytes). Carries zero raw prompts,
/// assistant text, diffs, or secrets.
pub(in crate::acp) fn build_continuity_handoff_block(meta: &ContinuityHandoffMetadata) -> String {
    let prior_execution_id = sanitize_handoff_token(&meta.prior_execution_id, 128)
        .unwrap_or_else(|| "unknown".to_string());
    let from_harness = sanitize_handoff_token(&meta.from_harness, 32)
        .unwrap_or_else(|| "unknown".to_string());
    let to_harness = sanitize_handoff_token(&meta.to_harness, 32)
        .unwrap_or_else(|| "unknown".to_string());
    let base_sha = meta
        .base_sha
        .as_deref()
        .map(str::trim)
        .filter(|s| is_sha_hex(s))
        .map(str::to_ascii_lowercase)
        .unwrap_or_else(|| "none".to_string());
    let head_sha = meta
        .head_sha
        .as_deref()
        .map(str::trim)
        .filter(|s| is_sha_hex(s))
        .map(str::to_ascii_lowercase)
        .unwrap_or_else(|| "none".to_string());

    let safe_paths: Vec<(&str, &str)> = meta
        .touched_paths
        .iter()
        .filter(|(path, status)| {
            !path.is_empty()
                && !status.is_empty()
                && !path.chars().any(is_forbidden_control_or_format_char)
                && !status
                    .chars()
                    .any(|c| is_forbidden_control_or_format_char(c) || c.is_whitespace())
                && !contains_reserved_host_context_delimiter(path)
                && !contains_reserved_host_context_delimiter(status)
        })
        .map(|(path, status)| (path.as_str(), status.as_str()))
        .collect();
    let safe_tools: Vec<(&str, &str, &str, Option<&str>)> = meta
        .recent_tools
        .iter()
        .filter(|fact| {
            let valid_token = |s: &str| {
                !s.is_empty()
                    && !s
                        .chars()
                        .any(|c| is_forbidden_control_or_format_char(c) || c.is_whitespace())
                    && !contains_reserved_host_context_delimiter(s)
            };
            valid_token(&fact.category) && valid_token(&fact.name) && valid_token(&fact.outcome)
        })
        .map(|fact| {
            let target = fact.target.as_deref().filter(|t| {
                !t.is_empty()
                    && !t.chars().any(is_forbidden_control_or_format_char)
                    && !contains_reserved_host_context_delimiter(t)
            });
            (
                fact.category.as_str(),
                fact.name.as_str(),
                fact.outcome.as_str(),
                target,
            )
        })
        .collect();

    let head = format!(
        "{CONTINUITY_HANDOFF_HEADER}\npriorExecutionId={prior_execution_id}\nfromHarness={from_harness}\ntoHarness={to_harness}\nbaseSha={base_sha}\nheadSha={head_sha}"
    );
    let paths_header = format!("\ntouchedPaths={}", safe_paths.len());
    let tools_header = format!("\nrecentTools={}", safe_tools.len());
    let footer = format!("\n{CONTINUITY_HANDOFF_FOOTER}");

    let fixed_len = head.len() + paths_header.len() + tools_header.len() + footer.len();
    if fixed_len > MAX_CONTINUITY_HANDOFF_BYTES {
        let minimal = format!("{head}{footer}");
        return minimal;
    }

    let remaining = MAX_CONTINUITY_HANDOFF_BYTES - fixed_len;
    let tools_reserve = if safe_tools.is_empty() {
        0
    } else {
        remaining.min(512)
    };
    let paths_budget = remaining.saturating_sub(tools_reserve);

    let mut paths_body = String::new();
    let total_paths = safe_paths.len();
    let mut omitted_paths = 0usize;
    for (idx, (path, status)) in safe_paths.iter().enumerate() {
        let line = format!("\n- {path} ({status})");
        let after = total_paths.saturating_sub(idx + 1);
        let suffix_reserve = if after > 0 {
            format!("\n... (+{after} paths omitted)").len()
        } else {
            0
        };
        if paths_body.len() + line.len() + suffix_reserve > paths_budget {
            omitted_paths = total_paths - idx;
            break;
        }
        paths_body.push_str(&line);
    }
    if omitted_paths > 0 {
        let note = format!("\n... (+{omitted_paths} paths omitted)");
        if paths_body.len() + note.len() <= paths_budget {
            paths_body.push_str(&note);
        }
    }

    let tools_budget = remaining.saturating_sub(paths_body.len());
    let mut tools_body = String::new();
    let total_tools = safe_tools.len();
    let mut omitted_tools = 0usize;
    for (idx, (category, name, outcome, target)) in safe_tools.iter().enumerate() {
        let line = match target {
            Some(target) => format!("\n- {category}/{name} outcome={outcome} target={target}"),
            None => format!("\n- {category}/{name} outcome={outcome}"),
        };
        let after = total_tools.saturating_sub(idx + 1);
        let suffix_reserve = if after > 0 {
            format!("\n... (+{after} tools omitted)").len()
        } else {
            0
        };
        if tools_body.len() + line.len() + suffix_reserve > tools_budget {
            omitted_tools = total_tools - idx;
            break;
        }
        tools_body.push_str(&line);
    }
    if omitted_tools > 0 {
        let note = format!("\n... (+{omitted_tools} tools omitted)");
        if tools_body.len() + note.len() <= tools_budget {
            tools_body.push_str(&note);
        }
    }

    let out = format!("{head}{paths_header}{paths_body}{tools_header}{tools_body}{footer}");
    if out.len() <= MAX_CONTINUITY_HANDOFF_BYTES {
        out
    } else {
        format!("{head}{footer}")
    }
}

/// Only an explicit replay-idle marker closes the window early. A historical
/// `state_update` of `idle` is part of a multi-turn replay and must not.
pub(in crate::acp) fn session_load_replay_went_idle(update: &Value) -> bool {
    update
        .pointer("/_meta/t3SessionLoadReady")
        .and_then(Value::as_str)
        == Some("replay_idle")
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
        Ok(())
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
        let (in_ram, cwd) = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            (
                rt.threads.iter().any(|t| t.execution_id == execution_id),
                rt.meta.cwd.clone(),
            )
        };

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
                rt.meta.harness = indexed.harness.clone();
                rt.meta.model = initial_model_for_harness(&indexed.harness);
                if indexed.harness == "agy" && is_third_party_agy_model_id(&rt.meta.model) {
                    rt.meta.model.clear();
                }
                rt.meta.models.clear();
                rt.meta.ready = false;
                rt.meta.reason = None;
            }
            if let Err(reason) = self.ensure() {
                return AcpReply::failure(&reason);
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
        } else if let Err(reason) = self.ensure() {
            return AcpReply::failure(&reason);
        }

        let (acp_session_id, thread_harness, prior, cwd) = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            let cwd = rt.meta.cwd.clone();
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
            let prior = TranscriptHold {
                messages: std::mem::take(&mut thread.messages),
                agent_bytes: std::mem::replace(&mut thread.agent_bytes, 0),
                consumed_prompt_message_id: thread.consumed_prompt_message_id.take(),
                unconsumed_user_prompt: thread.unconsumed_user_prompt.take(),
            };
            (
                thread.acp_session_id.clone(),
                thread.harness.clone(),
                prior,
                cwd,
            )
        };
        self.disarm_grok_watchdog(execution_id);
        {
            let Ok(mut policy) = self.shared.lock_policy() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            policy.thread_grants.clear_execution(execution_id);
        }
        let loaded = self.request(
            "session/load",
            json!({ "sessionId": acp_session_id, "cwd": cwd, "mcpServers": [] }),
            self.session_load_timeout_for(&thread_harness),
        );
        let succeeded = loaded.is_ok();
        if self
            .finish_session_load(execution_id, succeeded, prior)
            .is_err()
        {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        if let Err(ref err) = loaded {
            if err == HOST_STATE_POISONED || self.shared.is_poisoned() {
                return AcpReply::failure(HOST_STATE_POISONED);
            }
            if inserted_from_index {
                if let Ok(mut rt) = self.shared.lock_runtime() {
                    rt.threads.retain(|t| t.execution_id != execution_id);
                } else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                }
            }
            if err == "auth_required" {
                self.fail("auth_required");
                return AcpReply::failure("auth_required");
            }
            return AcpReply::failure("resume_unavailable");
        }
        if let Ok(ref loaded_val) = loaded {
            let mut parsed_opts = parse_session_config_options(loaded_val);
            let _ = self.with_driver(&thread_harness, |driver| {
                driver.post_load_session(
                    &acp_session_id,
                    loaded_val,
                    &mut parsed_opts,
                    &mut |method, params, timeout| self.request(method, params, timeout),
                );
            });
            let uses_modes = loaded_val.get("modes").and_then(Value::as_object).is_some();
            if !parsed_opts.is_empty() || uses_modes {
                let normalized = self.normalize_options_for_harness(&thread_harness, &parsed_opts);
                let Ok(mut rt) = self.shared.lock_runtime() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                if let Some(thread) = rt
                    .threads
                    .iter_mut()
                    .find(|t| t.execution_id == execution_id)
                {
                    if !normalized.is_empty() {
                        thread.config_options = normalized;
                    }
                    thread.uses_modes = uses_modes;
                }
            }
        }
        if self.session_token().is_empty() {
            let _ = self.bootstrap_session("");
        }
        let active_source = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            let source = rt.active_source;
            rt.thread_active_sources
                .insert(execution_id.to_string(), source);
            source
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
                return Ok(Some(ContinuityHandoffMetadata {
                    prior_execution_id: prior_execution_id.to_string(),
                    from_harness: prior.harness.clone(),
                    to_harness: target_harness.to_string(),
                    base_sha: prior.base_sha.clone(),
                    head_sha: prior.head_sha.clone(),
                    touched_paths,
                    edited_paths_count,
                    recent_tools,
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
        Ok(Some(ContinuityHandoffMetadata {
            prior_execution_id: prior_execution_id.to_string(),
            from_harness: indexed.harness,
            to_harness: target_harness.to_string(),
            base_sha: indexed.base_sha,
            head_sha: indexed.head_sha,
            touched_paths: Vec::new(),
            edited_paths_count: 0,
            recent_tools: Vec::new(),
        }))
    }

    /// Continue a prior thread onto a target ACP harness (`acp_continue_thread`).
    ///
    /// Because ACP `sessionId`s are harness-private, this opens a fresh admitted
    /// execution on `target_harness` linked to `prior_execution_id`, queues a
    /// metadata-only `[Nous Continuity Handoff v1]` block (`<= 2 KiB`) for the
    /// first prompt alongside K5 start-context, and records `host:session:started`
    /// plus continuity lineage into `nous_events`. Zero raw prompts or transcripts
    /// are ever fetched from Postgres.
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
        let (any_busy, cwd) = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            (
                rt.threads
                    .iter()
                    .any(|t| t.status == "running" || t.loading_session),
                rt.meta.cwd.clone(),
            )
        };
        if any_busy {
            return AcpReply::failure("busy");
        }

        let handoff_meta = match self.collect_continuity_metadata(prior_id, target, &cwd) {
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
            rt.meta.harness = target.to_string();
            rt.meta.model = initial_model_for_harness(target);
            if target == "agy" && is_third_party_agy_model_id(&rt.meta.model) {
                rt.meta.model.clear();
            }
            rt.meta.models.clear();
            rt.meta.ready = false;
            rt.meta.reason = None;
        } else if target == "agy" {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            if is_third_party_agy_model_id(&rt.meta.model) {
                rt.meta.model.clear();
            }
        }

        if let Err(reason) = self.ensure() {
            return AcpReply::failure(&reason);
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
        if let Some(admitted_project_id) = parsed
            .get("projectId")
            .or_else(|| parsed.pointer("/identity/projectId"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| is_valid_project_id(id))
        {
            self.bind_project_id(Some(admitted_project_id.to_string()));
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
            Err(reason) => {
                if reason == "auth_required" {
                    self.fail("auth_required");
                    return AcpReply::failure("auth_required");
                }
                let Ok(rt) = self.shared.lock_runtime() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                if rt.meta.reason.as_deref() == Some("protocol_frame_too_large") {
                    return AcpReply::failure("protocol_frame_too_large");
                }
                return AcpReply::failure(&reason);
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
                &mut |method, params, timeout| self.request(method, params, timeout),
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

        let handoff_block = build_continuity_handoff_block(&handoff_meta);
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
            rt.threads.push(Thread {
                execution_id: execution_id.clone(),
                prior_execution_id: Some(prior_id.to_string()),
                pending_continuity_handoff: Some(handoff_block),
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
        if let Some(ref base) = handoff_meta.base_sha {
            if is_sha40(base) {
                record_body["baseSha"] = json!(base.trim().to_ascii_lowercase());
            }
        }
        if let Some(ref head) = handoff_meta.head_sha {
            if is_sha40(head) {
                record_body["headSha"] = json!(head.trim().to_ascii_lowercase());
            }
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
