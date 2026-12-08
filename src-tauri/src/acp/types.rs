// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Public DTOs and internal runtime/state structs for the ACP desk.

use super::handoff_capsule::{HandoffDecisionsSnapshot, HandoffTurn};
use super::protocol::clip;
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::process::ExitStatus;
use std::sync::mpsc::Sender;
use std::time::Instant;

#[derive(Debug, PartialEq, Eq)]
pub(in crate::acp) enum BoundedLineOutcome {
    Line,
    Eof,
    TooLarge,
    IoError,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelChoice {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelState {
    pub current: String,
    pub options: Vec<ModelChoice>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigOptionChoiceDto {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigOptionDto {
    pub id: String,
    pub label: String,
    pub category: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_value: Option<String>,
    pub options: Vec<ConfigOptionChoiceDto>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessCard {
    pub kind: String,
    pub label: String,
    pub installed: bool,
    pub version: String,
    pub signed_in: Option<bool>,
    pub auth_hint: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpReply {
    pub ok: bool,
    pub reason: Option<String>,
    pub execution_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prior_execution_id: Option<String>,
    pub harness: Option<String>,
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub idle_timeout_secs: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reset_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queued: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queued_count: Option<usize>,
}

impl AcpReply {
    pub fn failure(reason: &str) -> Self {
        Self {
            ok: false,
            reason: Some(reason.to_string()),
            execution_id: None,
            prior_execution_id: None,
            harness: None,
            status: None,
            idle_timeout_secs: None,
            reset_at: None,
            error_message: None,
            error_code: None,
            queued: None,
            queued_count: None,
        }
    }

    pub(in crate::acp) fn failure_with_detail(
        reason: &str,
        harness: Option<&str>,
        error_code: Option<i64>,
        error_message: Option<String>,
    ) -> Self {
        Self {
            ok: false,
            reason: Some(reason.to_string()),
            execution_id: None,
            prior_execution_id: None,
            harness: harness.map(str::to_string),
            status: None,
            idle_timeout_secs: None,
            reset_at: None,
            error_message,
            error_code,
            queued: None,
            queued_count: None,
        }
    }

    pub(in crate::acp) fn failure_for_thread(
        execution_id: String,
        harness: &str,
        status: &str,
        reason: &str,
    ) -> Self {
        Self {
            ok: false,
            reason: Some(reason.to_string()),
            execution_id: Some(execution_id),
            prior_execution_id: None,
            harness: Some(harness.to_string()),
            status: Some(status.to_string()),
            idle_timeout_secs: None,
            reset_at: None,
            error_message: None,
            error_code: None,
            queued: None,
            queued_count: None,
        }
    }

    pub(in crate::acp) fn with_idle_timeout_secs(mut self, secs: u64) -> Self {
        self.idle_timeout_secs = Some(secs);
        self
    }

    pub(in crate::acp) fn with_reset_at(mut self, reset_at: Option<String>) -> Self {
        self.reset_at = reset_at;
        self
    }

    pub(in crate::acp) fn with_error_detail(
        mut self,
        code: Option<i64>,
        message: Option<String>,
    ) -> Self {
        self.error_code = code;
        self.error_message = message;
        self
    }

    pub(in crate::acp) fn queued(
        execution_id: String,
        harness: &str,
        queued_count: usize,
    ) -> Self {
        Self {
            ok: true,
            reason: None,
            execution_id: Some(execution_id),
            prior_execution_id: None,
            harness: Some(harness.to_string()),
            status: Some("queued".to_string()),
            idle_timeout_secs: None,
            reset_at: None,
            error_message: None,
            error_code: None,
            queued: Some(true),
            queued_count: Some(queued_count),
        }
    }

    pub(in crate::acp) fn success(
        execution_id: Option<String>,
        harness: &str,
        status: &str,
    ) -> Self {
        Self {
            ok: true,
            reason: None,
            execution_id,
            prior_execution_id: None,
            harness: Some(harness.to_string()),
            status: Some(status.to_string()),
            idle_timeout_secs: None,
            reset_at: None,
            error_message: None,
            error_code: None,
            queued: None,
            queued_count: None,
        }
    }

    pub(in crate::acp) fn continued(
        execution_id: String,
        prior_execution_id: String,
        harness: &str,
        status: &str,
    ) -> Self {
        Self {
            ok: true,
            reason: None,
            execution_id: Some(execution_id),
            prior_execution_id: Some(prior_execution_id),
            harness: Some(harness.to_string()),
            status: Some(status.to_string()),
            idle_timeout_secs: None,
            reset_at: None,
            error_message: None,
            error_code: None,
            queued: None,
            queued_count: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub role: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    pub turn_index: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolRow {
    pub id: String,
    pub name: String,
    pub category: String,
    pub title: String,
    pub status: String,
    pub target: String,
    pub diff: String,
    pub sha: String,
    pub turn_index: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanRow {
    pub title: String,
    pub status: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRow {
    pub path: String,
    pub status: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSnapshot {
    pub execution_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prior_execution_id: Option<String>,
    pub title: String,
    pub status: String,
    pub harness: String,
    pub messages: Vec<Message>,
    pub tools: Vec<ToolRow>,
    pub plan: Vec<PlanRow>,
    pub files: Vec<FileRow>,
    pub usage: String,
    pub opened_files: Vec<FileRow>,
    pub edited_files: Vec<FileRow>,
    pub base_sha: Option<String>,
    pub head_sha: Option<String>,
    pub thinking_active: bool,
    pub thinking_ms: u64,
    pub config_options: Vec<ConfigOptionDto>,
    pub queued_prompts: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub queued_messages: Vec<String>,
}

pub(in crate::acp) struct Thread {
    pub(in crate::acp) execution_id: String,
    pub(in crate::acp) prior_execution_id: Option<String>,
    pub(in crate::acp) pending_continuity_handoff: Option<String>,
    pub(in crate::acp) acp_session_id: String,
    pub(in crate::acp) harness: String,
    pub(in crate::acp) title: String,
    pub(in crate::acp) status: String,
    pub(in crate::acp) messages: Vec<Message>,
    pub(in crate::acp) tools: Vec<ToolRow>,
    pub(in crate::acp) plan: Vec<PlanRow>,
    pub(in crate::acp) files: Vec<FileRow>,
    pub(in crate::acp) opened_files: Vec<FileRow>,
    pub(in crate::acp) edited_files: Vec<FileRow>,
    pub(in crate::acp) base_sha: Option<String>,
    pub(in crate::acp) head_sha: Option<String>,
    pub(in crate::acp) thinking_active: bool,
    pub(in crate::acp) thinking_ms: u64,
    pub(in crate::acp) thinking_started_at: Option<Instant>,
    pub(in crate::acp) config_options: Vec<ConfigOptionDto>,
    pub(in crate::acp) selected_model: Option<String>,
    pub(in crate::acp) selected_options: BTreeMap<String, String>,
    pub(in crate::acp) turn_index: u32,
    pub(in crate::acp) uses_modes: bool,
    pub(in crate::acp) first_prompt_dispatched: bool,
    pub(in crate::acp) k5_attached: bool,
    pub(in crate::acp) k5_capsule_id: Option<String>,
    pub(in crate::acp) usage: String,
    pub(in crate::acp) agent_bytes: usize,
    pub(in crate::acp) pending_stop_reason: Option<String>,
    pub(in crate::acp) queued_prompts: usize,
    pub(in crate::acp) unconsumed_user_prompt: Option<String>,
    pub(in crate::acp) consumed_prompt_message_id: Option<String>,
    pub(in crate::acp) active_prompt_rpc_id: Option<i64>,
    pub(in crate::acp) watchdog_tripped: bool,
    /// True from the moment `resume` sends `session/load` until that response
    /// returns or the replay goes idle. Replay lines still update the thread.
    pub(in crate::acp) loading_session: bool,
}

#[derive(Clone, Debug)]
pub(in crate::acp) struct GrokWatchdogState {
    pub(in crate::acp) armed_token: u64,
    pub(in crate::acp) last_activity_at: Instant,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::acp) struct BoundedToolFact {
    pub(in crate::acp) category: String,
    pub(in crate::acp) name: String,
    pub(in crate::acp) outcome: String,
    pub(in crate::acp) target: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(in crate::acp) struct ContinuityHandoffMetadata {
    pub(in crate::acp) prior_execution_id: String,
    pub(in crate::acp) from_harness: String,
    pub(in crate::acp) to_harness: String,
    pub(in crate::acp) base_sha: Option<String>,
    pub(in crate::acp) head_sha: Option<String>,
    pub(in crate::acp) touched_paths: Vec<(String, String)>,
    pub(in crate::acp) edited_paths_count: usize,
    pub(in crate::acp) recent_tools: Vec<BoundedToolFact>,
    pub(in crate::acp) task_id: Option<String>,
    pub(in crate::acp) task_title: Option<String>,
    pub(in crate::acp) task_description: Option<String>,
    pub(in crate::acp) turns: Vec<HandoffTurn>,
    pub(in crate::acp) plan_items: Vec<PlanRow>,
    pub(in crate::acp) decisions: Option<HandoffDecisionsSnapshot>,
}

#[derive(Clone, Debug, Default)]
pub(in crate::acp) struct ThreadFallbackState {
    pub(in crate::acp) visited_harnesses: BTreeSet<String>,
    pub(in crate::acp) last_k5_context_block: Option<String>,
    pub(in crate::acp) rehydrated_from_index: bool,
}

#[derive(Debug)]
pub(in crate::acp) struct PendingFallbackReplayEntry {
    pub(in crate::acp) execution_id: String,
    pub(in crate::acp) to_harness: String,
    pub(in crate::acp) sender: Sender<bool>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HarnessReadinessEntry {
    /// Native CLI login state from `driver.check_signed_in` (or test override),
    /// tracked independently from env/keychain credentials.
    pub cli_signed_in: Option<bool>,
    /// Composite readiness: ready via native CLI login, configured env/keychain
    /// credential + installed binary, or active ready session.
    pub signed_in: Option<bool>,
}

pub(in crate::acp) struct Meta {
    pub(in crate::acp) harness: String,
    pub(in crate::acp) model: String,
    pub(in crate::acp) models: Vec<ModelChoice>,
    pub(in crate::acp) ready: bool,
    pub(in crate::acp) reason: Option<String>,
    pub(in crate::acp) error_code: Option<i64>,
    pub(in crate::acp) error_message: Option<String>,
    pub(in crate::acp) session_token: String,
    pub(in crate::acp) cwd: PathBuf,
    pub(in crate::acp) project_id: Option<String>,
}

#[derive(Debug)]
pub(in crate::acp) enum ReapOutcome {
    NoChild,
    Reaped(#[allow(dead_code)] ExitStatus),
    TimedOut,
}

pub(in crate::acp) fn usable_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
}

/// Validate a selectable ACP config option value or mode identifier.
/// Permits bracketed model slugs up to 120 chars (such as
/// `composer-2.5[fast=true]` or `default[]`) while rejecting whitespace,
/// newlines, control characters, quotes, backslashes, and `--` flags.
pub(in crate::acp) fn config_option_value_ok(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && !value.starts_with("--")
        && value
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && byte != b'"' && byte != b'\\')
}

pub(in crate::acp) fn parse_config_option_choice(raw: &Value) -> Option<ConfigOptionChoiceDto> {
    let id = raw
        .get("value")
        .or_else(|| raw.get("id"))
        .or_else(|| raw.get("optionId"))
        .and_then(Value::as_str)
        .filter(|value| config_option_value_ok(value))?;
    let label = raw
        .get("name")
        .or_else(|| raw.get("label"))
        .and_then(Value::as_str)
        .unwrap_or(id);
    let description = raw
        .get("description")
        .and_then(Value::as_str)
        .map(|text| clip(text, 160))
        .filter(|text| !text.is_empty());
    Some(ConfigOptionChoiceDto {
        id: id.to_string(),
        label: clip(label, 80),
        description,
    })
}

pub(in crate::acp) fn parse_config_option_dto(raw: &Value) -> Option<ConfigOptionDto> {
    let id = raw
        .get("id")
        .or_else(|| raw.get("configId"))
        .and_then(Value::as_str)
        .filter(|value| usable_id(value))?;
    let label = raw
        .get("name")
        .or_else(|| raw.get("label"))
        .and_then(Value::as_str)
        .unwrap_or(id);
    let category = raw
        .get("category")
        .and_then(Value::as_str)
        .filter(|value| usable_id(value))
        .unwrap_or(id);
    let kind = raw
        .get("type")
        .and_then(Value::as_str)
        .filter(|value| usable_id(value))
        .unwrap_or("select");
    let current_value = raw
        .get("currentValue")
        .or_else(|| raw.get("value"))
        .and_then(Value::as_str)
        .filter(|value| config_option_value_ok(value))
        .map(str::to_string);
    let options = raw
        .get("options")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .take(64)
                .filter_map(parse_config_option_choice)
                .collect()
        })
        .unwrap_or_default();
    Some(ConfigOptionDto {
        id: id.to_string(),
        label: clip(label, 80),
        category: clip(category, 40),
        kind: clip(kind, 24),
        current_value,
        options,
    })
}

/// Harness-neutral parser for `session/new` `configOptions` (plus `modes`
/// synthesis when the server reports `modes` without an explicit `"mode"`
/// config option entry).
pub(in crate::acp) fn parse_session_config_options(created: &Value) -> Vec<ConfigOptionDto> {
    let mut parsed: Vec<ConfigOptionDto> = created
        .get("configOptions")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .take(16)
                .filter_map(parse_config_option_dto)
                .collect()
        })
        .unwrap_or_default();

    if !parsed.iter().any(|opt| opt.id == "mode")
        && let Some(modes) = created.get("modes").and_then(Value::as_object) {
            let current_value = modes
                .get("currentModeId")
                .and_then(Value::as_str)
                .filter(|value| config_option_value_ok(value))
                .map(str::to_string);
            let options: Vec<ConfigOptionChoiceDto> = modes
                .get("availableModes")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .take(32)
                        .filter_map(parse_config_option_choice)
                        .collect()
                })
                .unwrap_or_default();
            if current_value.is_some() || !options.is_empty() {
                parsed.push(ConfigOptionDto {
                    id: "mode".into(),
                    label: "Mode".into(),
                    category: "mode".into(),
                    kind: "select".into(),
                    current_value,
                    options,
                });
            }
        }

    parsed
}

/// Prior transcript held aside while `session/load` replays into an empty buffer.
/// A failed load puts it back. A successful load drops it.
pub(in crate::acp) struct TranscriptHold {
    pub(in crate::acp) messages: Vec<Message>,
    pub(in crate::acp) agent_bytes: usize,
    pub(in crate::acp) consumed_prompt_message_id: Option<String>,
    pub(in crate::acp) unconsumed_user_prompt: Option<String>,
    pub(in crate::acp) turn_index: u32,
}
