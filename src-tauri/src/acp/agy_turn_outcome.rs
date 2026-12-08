// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
//
// Classification patterns and test fixtures adapted from T3 Code
// (`apps/server/src/provider/acp/AntigravityTurnOutcome.ts` and
// `AntigravityTurnOutcome.test.ts`, Copyright (c) T3 Tools Inc., MIT License).

//! Antigravity (`agy`) turn-outcome error classifier (US-23 / G1).
//!
//! `agy` frequently reports upstream quota/rate-limit (429 / `RESOURCE_EXHAUSTED` /
//! `QUOTA_EXHAUSTED`) and backend failures (4xx/5xx, account verification, broken
//! thinking signatures) inside failed tool outputs or an explicit
//! `"Agent execution terminated due to error"` prefix while still closing
//! `session/prompt` with `stopReason: "end_turn"`.
//!
//! Unlike T3 Code, Nous does not read `agy`'s private SQLite conversation files
//! under `~/.gemini`. Instead, this module collects strictly bounded per-turn
//! evidence from live ACP `session/update` notifications (`tool_call` /
//! `tool_call_update` with failed status, plus agent message segments carrying
//! the explicit termination prefix) and classifies outcomes deterministically
//! without ever classifying from ordinary reply text that merely quotes a
//! notice.

use super::protocol::{clip, is_forbidden_control_or_format_char};
use crate::settings_store::looks_like_raw_secret_token;
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};

/// Maximum bytes retained per captured error payload (matches T3's 16 KiB cap
/// so trailing stack traces do not bloat RAM or scan time).
pub(in crate::acp) const MAX_ERROR_PAYLOAD_BYTES: usize = 16_384;

/// Maximum error items buffered per turn for failed tool outputs / error messages.
const MAX_EVIDENCE_ITEMS: usize = 4;

/// Maximum length of user-visible error messages surfaced through Channel-1 IPC.
pub(in crate::acp) const MAX_VISIBLE_ERROR_CHARS: usize = 200;

/// Exact termination prefix emitted by the `agy` Go harness on upstream failures.
pub(in crate::acp) const AGY_TERMINATION_PREFIX: &str = "Agent execution terminated due to error";

/// Per-turn bounded evidence collected during `apply_update` for `agy` turns.
/// Cleared at the start of every turn and never persisted to durable storage.
#[derive(Clone, Debug, Default)]
pub(in crate::acp) struct AgyTurnEvidence {
    /// Bounded payloads captured from `tool_call` / `tool_call_update` frames
    /// whose status is `"failed"` or `"error"`.
    pub(in crate::acp) failed_tool_texts: Vec<String>,
    /// Bounded agent message segments that began with `AGY_TERMINATION_PREFIX`.
    pub(in crate::acp) terminating_agent_texts: Vec<String>,
    /// Current coalescing buffer for an in-flight agent message segment so
    /// chunked `"Agent execution terminated due to error..."` streams match
    /// across chunk boundaries without classifying ordinary reply text.
    current_agent_msg_id: Option<String>,
    current_agent_msg_buf: String,
    /// True once the model produced an ordinary non-error reply or completed a
    /// tool call during this turn (used to distinguish a 404 bad-model failure
    /// from a transient post-response edge 404).
    pub(in crate::acp) reached_model: bool,
}

impl AgyTurnEvidence {
    pub(in crate::acp) fn clear(&mut self) {
        self.failed_tool_texts.clear();
        self.terminating_agent_texts.clear();
        self.current_agent_msg_id = None;
        self.current_agent_msg_buf.clear();
        self.reached_model = false;
    }

    /// Record an `agent_message_chunk` observed during an `agy` turn.
    pub(in crate::acp) fn record_agent_chunk(&mut self, text: &str, message_id: Option<&str>) {
        if text.is_empty() {
            return;
        }
        let same_segment = match (self.current_agent_msg_id.as_deref(), message_id) {
            (Some(prev), Some(next)) => prev == next,
            (None, None) => !self.current_agent_msg_buf.is_empty(),
            _ => false,
        };
        if !same_segment {
            self.flush_current_agent_segment();
            self.current_agent_msg_id = message_id.map(str::to_string);
            self.current_agent_msg_buf.clear();
        }
        append_capped_bytes(&mut self.current_agent_msg_buf, text, MAX_ERROR_PAYLOAD_BYTES);
        if !starts_with_termination_prefix(&self.current_agent_msg_buf)
            && !could_be_partial_termination_prefix(&self.current_agent_msg_buf)
        {
            self.reached_model = true;
        }
    }

    /// Record a `tool_call` or `tool_call_update` observed during an `agy` turn.
    pub(in crate::acp) fn record_tool_update(&mut self, update: &Value, status: &str) {
        // A tool boundary ends the previous agent message segment.
        self.flush_current_agent_segment();
        let lower = status.trim().to_ascii_lowercase();
        if matches!(lower.as_str(), "completed" | "succeeded" | "done" | "ok") {
            self.reached_model = true;
            return;
        }
        if !matches!(lower.as_str(), "failed" | "error") {
            return;
        }
        if let Some(payload) = extract_tool_error_text(update) {
            push_bounded_item(&mut self.failed_tool_texts, payload);
        }
    }

    fn flush_current_agent_segment(&mut self) {
        if self.current_agent_msg_buf.is_empty() {
            return;
        }
        if starts_with_termination_prefix(&self.current_agent_msg_buf) {
            let segment = std::mem::take(&mut self.current_agent_msg_buf);
            push_bounded_item(&mut self.terminating_agent_texts, segment);
        } else {
            if !self.current_agent_msg_buf.trim().is_empty() {
                self.reached_model = true;
            }
            self.current_agent_msg_buf.clear();
        }
        self.current_agent_msg_id = None;
    }

    fn finalize_segments(&self) -> Vec<&str> {
        let mut out: Vec<&str> = self
            .terminating_agent_texts
            .iter()
            .map(String::as_str)
            .collect();
        if !self.current_agent_msg_buf.is_empty()
            && starts_with_termination_prefix(&self.current_agent_msg_buf)
        {
            out.push(self.current_agent_msg_buf.as_str());
        }
        out
    }
}

/// Structured classification of an `agy` upstream turn failure.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::acp) struct AgyTurnFailure {
    /// Host refusal reason consumed by `try_auto_fallback_turn` and UI copy:
    /// either `"rate_limit"` or `"provider_error"`.
    pub(in crate::acp) reason: &'static str,
    /// Upstream provider error status/code (e.g. `"RESOURCE_EXHAUSTED"`,
    /// `"QUOTA_EXHAUSTED"`, `"VALIDATION_REQUIRED"`, `"INVALID_THINKING_SIGNATURE"`).
    pub(in crate::acp) code: Option<String>,
    /// Redacted, bounded human-readable error message for Channel-1 IPC/UI.
    pub(in crate::acp) message: String,
    pub(in crate::acp) retryable: bool,
    /// ISO-8601 UTC timestamp when quota/rate limit resets, if reported.
    pub(in crate::acp) reset_at: Option<String>,
    /// True when the native session history is irreparably broken (e.g.
    /// `INVALID_THINKING_SIGNATURE`) and the next prompt must open a fresh session.
    pub(in crate::acp) thread_broken: bool,
    /// Trusted `https://accounts.google.com/...` verification link if present.
    pub(in crate::acp) verification_url: Option<String>,
}

/// Return current wall-clock time as milliseconds since UNIX epoch.
pub(in crate::acp) fn current_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Classify an `agy` prompt completion (`stopReason` + bounded per-turn evidence).
///
/// Returns `None` when the turn succeeded normally — including when the model's
/// ordinary reply quotes a quota notice or `Error 429` text without a failed
/// tool status or the `Agent execution terminated due to error` prefix.
pub(in crate::acp) fn classify_agy_turn_outcome(
    stop_reason: &str,
    evidence: &AgyTurnEvidence,
    now_epoch_ms: Option<i64>,
) -> Option<AgyTurnFailure> {
    let stop = stop_reason.trim();
    if stop == "cancelled" {
        return None;
    }

    let terminating_msgs = evidence.finalize_segments();

    // 1. Collect candidate error payloads strictly from:
    //    - failed tool outputs (must carry the termination prefix or a structured
    //      upstream API error pattern so ordinary tool failures like failing unit
    //      tests do not falsely fail a turn), and
    //    - agent message segments starting with `Agent execution terminated due to error`.
    let mut best_text: Option<&str> = None;
    for text in evidence
        .failed_tool_texts
        .iter()
        .rev()
        .map(String::as_str)
        .chain(terminating_msgs.iter().rev().copied())
    {
        if has_structured_upstream_signal(text) {
            best_text = Some(text);
            break;
        }
        if best_text.is_none() && contains_termination_prefix(text) {
            best_text = Some(text);
        }
    }

    if stop != "refusal" && best_text.is_none() {
        return None;
    }

    let text = best_text.unwrap_or("");
    classify_error_payload(stop, text, evidence.reached_model, now_epoch_ms)
}

fn classify_error_payload(
    stop_reason: &str,
    text: &str,
    reached_model: bool,
    now_epoch_ms: Option<i64>,
) -> Option<AgyTurnFailure> {
    let api_err = parse_api_error(text).or_else(|| parse_status_error(text));

    // The agent maps the SDK's QUOTA_EXHAUSTED stop reason to `refusal`.
    if stop_reason == "refusal" || has_quota_exhausted_reason(text) {
        let code = api_err
            .as_ref()
            .map(|e| e.status.clone())
            .unwrap_or_else(|| "QUOTA_EXHAUSTED".to_string());
        return Some(AgyTurnFailure {
            reason: "rate_limit",
            code: Some(code),
            message: "You have reached your Antigravity quota for this period.".to_string(),
            retryable: true,
            reset_at: reset_at_from(text, now_epoch_ms),
            thread_broken: false,
            verification_url: None,
        });
    }

    if has_invalid_thinking_signature(text) {
        return Some(AgyTurnFailure {
            reason: "provider_error",
            code: Some("INVALID_THINKING_SIGNATURE".to_string()),
            message: "Antigravity's saved conversation can no longer be sent to the model. The next message starts a fresh Antigravity session.".to_string(),
            retryable: true,
            reset_at: None,
            thread_broken: true,
            verification_url: None,
        });
    }

    if let Some(verification) = parse_verification_error(text) {
        return Some(AgyTurnFailure {
            reason: "provider_error",
            code: Some("VALIDATION_REQUIRED".to_string()),
            message: "Verify your Google account, then retry this turn.".to_string(),
            retryable: false,
            reset_at: None,
            thread_broken: false,
            verification_url: verification.validation_url,
        });
    }

    let Some(parsed) = api_err else {
        return Some(AgyTurnFailure {
            reason: "provider_error",
            code: None,
            message: "Antigravity stopped this turn because of an error.".to_string(),
            retryable: false,
            reset_at: None,
            thread_broken: false,
            verification_url: None,
        });
    };

    let rate_limited = parsed.http_status == 429 || parsed.status == "RESOURCE_EXHAUSTED";
    let transient_not_found = parsed.http_status == 404 && reached_model;
    let retryable = rate_limited || transient_not_found || parsed.http_status >= 500;
    let visible_msg = sanitize_visible_error_text(&parsed.message)
        .unwrap_or_else(|| "Antigravity stopped this turn because of an error.".to_string());

    Some(AgyTurnFailure {
        reason: if rate_limited {
            "rate_limit"
        } else {
            "provider_error"
        },
        code: Some(parsed.status),
        message: visible_msg,
        retryable,
        reset_at: reset_at_from(text, now_epoch_ms),
        thread_broken: false,
        verification_url: None,
    })
}

/// Sanitize and redact an error message for Channel-1 IPC/UI display:
/// strips control/format characters, collapses whitespace, redacts secret-like
/// tokens/PEM blocks/Bearer credentials, and clips to `MAX_VISIBLE_ERROR_CHARS`.
pub(in crate::acp) fn sanitize_visible_error_text(raw: &str) -> Option<String> {
    if raw.is_empty() {
        return None;
    }
    let bounded = clip_utf8_bytes(raw, 2048);
    let mut cleaned = String::with_capacity(bounded.len().min(256));
    let mut prev_space = true;
    for ch in bounded.chars() {
        if ch.is_whitespace() {
            if !prev_space {
                cleaned.push(' ');
                prev_space = true;
            }
        } else if !is_forbidden_control_or_format_char(ch) {
            cleaned.push(ch);
            prev_space = false;
        }
    }
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return None;
    }
    let redacted = redact_secrets_in_error_text(trimmed);
    let final_trimmed = redacted.trim();
    if final_trimmed.is_empty() {
        None
    } else {
        Some(clip(final_trimmed, MAX_VISIBLE_ERROR_CHARS))
    }
}

fn redact_secrets_in_error_text(text: &str) -> String {
    if text.contains("-----BEGIN ") && text.contains("PRIVATE KEY-----") {
        return "[REDACTED_SECRET]".to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut prev_was_bearer = false;
    for (idx, token) in text.split(' ').enumerate() {
        if idx > 0 {
            out.push(' ');
        }
        if token.is_empty() {
            continue;
        }
        if prev_was_bearer {
            out.push_str("[REDACTED_SECRET]");
            prev_was_bearer = false;
            continue;
        }
        let unquoted = token.trim_matches(|c: char| {
            matches!(
                c,
                '"' | '\'' | '`' | '(' | ')' | '[' | ']' | '{' | '}' | ',' | ';' | ':'
            )
        });
        if unquoted.eq_ignore_ascii_case("bearer") {
            out.push_str(token);
            prev_was_bearer = true;
            continue;
        }
        if let Some((lhs, rhs)) = split_secret_assignment(token) {
            if is_sensitive_key_name(lhs) && !rhs.is_empty() {
                out.push_str(lhs);
                out.push_str("=[REDACTED_SECRET]");
                continue;
            }
            if looks_like_secret_value(rhs) {
                out.push_str(lhs);
                out.push_str("=[REDACTED_SECRET]");
                continue;
            }
        }
        if looks_like_secret_value(unquoted) {
            out.push_str("[REDACTED_SECRET]");
        } else {
            out.push_str(token);
        }
    }
    out
}

fn split_secret_assignment(token: &str) -> Option<(&str, &str)> {
    let idx = token.find('=')?;
    let lhs = &token[..idx];
    let rhs = token[idx + 1..].trim_matches(|c: char| matches!(c, '"' | '\'' | ',' | ';' | ')'));
    if lhs.is_empty() {
        None
    } else {
        Some((lhs, rhs))
    }
}

fn is_sensitive_key_name(key: &str) -> bool {
    let lower = key
        .trim_matches(|c: char| matches!(c, '"' | '\'' | '(' | '{' | '['))
        .to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "api_key"
            | "apikey"
            | "x-api-key"
            | "authorization"
            | "access_token"
            | "refresh_token"
            | "auth_token"
            | "token"
            | "secret"
            | "client_secret"
            | "password"
            | "private_key"
            | "gemini_api_key"
            | "cursor_api_key"
            | "xai_api_key"
            | "anthropic_api_key"
    )
}

fn looks_like_secret_value(value: &str) -> bool {
    if value.is_empty() {
        return false;
    }
    if looks_like_raw_secret_token(value) {
        return true;
    }
    let lower = value.to_ascii_lowercase();
    (lower.starts_with("sk-") && value.len() >= 12)
        || (lower.starts_with("xai-") && value.len() >= 12)
        || (lower.starts_with("aiza") && value.len() >= 16)
        || (lower.starts_with("ghp_") && value.len() >= 12)
        || (lower.starts_with("glpat-") && value.len() >= 12)
        || (lower.starts_with("ya29.") && value.len() >= 16)
}

fn push_bounded_item(vec: &mut Vec<String>, item: String) {
    if item.is_empty() {
        return;
    }
    if vec.len() >= MAX_EVIDENCE_ITEMS {
        vec.remove(0);
    }
    vec.push(item);
}

fn append_capped_bytes(buf: &mut String, chunk: &str, max_bytes: usize) {
    if buf.len() >= max_bytes {
        return;
    }
    let remaining = max_bytes - buf.len();
    buf.push_str(clip_utf8_bytes(chunk, remaining));
}

fn clip_utf8_bytes(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn strip_leading_noise(text: &str) -> &str {
    text.trim_start_matches(|c: char| c.is_whitespace() || c.is_control())
}

fn starts_with_termination_prefix(text: &str) -> bool {
    strip_leading_noise(text).starts_with(AGY_TERMINATION_PREFIX)
}

fn could_be_partial_termination_prefix(text: &str) -> bool {
    let stripped = strip_leading_noise(text);
    !stripped.is_empty()
        && stripped.len() < AGY_TERMINATION_PREFIX.len()
        && AGY_TERMINATION_PREFIX.starts_with(stripped)
}

fn contains_termination_prefix(text: &str) -> bool {
    text.contains(AGY_TERMINATION_PREFIX)
}

fn push_tool_error_piece(out: &mut String, piece: &str) {
    let trimmed = piece.trim();
    if trimmed.is_empty() {
        return;
    }
    if !out.is_empty() {
        append_capped_bytes(out, "\n", MAX_ERROR_PAYLOAD_BYTES);
    }
    append_capped_bytes(out, trimmed, MAX_ERROR_PAYLOAD_BYTES);
}

fn extract_tool_error_text(update: &Value) -> Option<String> {
    let mut out = String::new();

    if let Some(raw_out) = update.get("rawOutput") {
        match raw_out {
            Value::String(s) => push_tool_error_piece(&mut out, s),
            Value::Object(map) => {
                for key in ["error", "message", "combinedOutput", "stderr", "output", "text"] {
                    if let Some(s) = map.get(key).and_then(Value::as_str) {
                        push_tool_error_piece(&mut out, s);
                    }
                }
                if out.is_empty()
                    && let Ok(serialized) = serde_json::to_string(raw_out)
                {
                    push_tool_error_piece(&mut out, &serialized);
                }
            }
            _ => {}
        }
    }

    if let Some(content) = update.get("content") {
        match content {
            Value::String(s) => push_tool_error_piece(&mut out, s),
            Value::Array(items) => {
                for item in items.iter().take(8) {
                    if let Some(s) = item.as_str() {
                        push_tool_error_piece(&mut out, s);
                    } else if let Some(s) = item
                        .get("text")
                        .or_else(|| item.pointer("/content/text"))
                        .and_then(Value::as_str)
                    {
                        push_tool_error_piece(&mut out, s);
                    }
                }
            }
            Value::Object(obj) => {
                if let Some(s) = obj.get("text").and_then(Value::as_str) {
                    push_tool_error_piece(&mut out, s);
                }
            }
            _ => {}
        }
    }

    for key in ["error", "message"] {
        if let Some(s) = update.get(key).and_then(Value::as_str) {
            push_tool_error_piece(&mut out, s);
        }
    }

    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn has_structured_upstream_signal(text: &str) -> bool {
    has_quota_exhausted_reason(text)
        || has_invalid_thinking_signature(text)
        || parse_verification_error(text).is_some()
        || parse_api_error(text).is_some()
        || parse_status_error(text).is_some()
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ParsedApiError {
    http_status: u16,
    message: String,
    status: String,
}

/// Match T3's `API_ERROR`:
/// `/Error (\d{3}), Message: ((?:(?!, Status: |Error \d{3}, Message: ).)+), Status: ([A-Z_]+|\d{3}[^,\n]*)/s`
fn parse_api_error(text: &str) -> Option<ParsedApiError> {
    let bytes = text.as_bytes();
    let mut pos = 0;
    while let Some(rel) = text[pos..].find("Error ") {
        let start = pos + rel;
        let code_start = start + "Error ".len();
        if code_start + 3 <= bytes.len()
            && bytes[code_start..code_start + 3]
                .iter()
                .all(u8::is_ascii_digit)
            && text[code_start + 3..].starts_with(", Message: ")
        {
            let http_status: u16 = text[code_start..code_start + 3].parse().ok()?;
            let msg_start = code_start + 3 + ", Message: ".len();
            let rest = &text[msg_start..];
            if let Some(status_rel) = rest.find(", Status: ") {
                let message_slice = &rest[..status_rel];
                if !message_slice.is_empty() && !contains_nested_error_start(message_slice) {
                    let status_start = msg_start + status_rel + ", Status: ".len();
                    if let Some(status) = parse_api_status_token(&text[status_start..]) {
                        return Some(ParsedApiError {
                            http_status,
                            message: message_slice.to_string(),
                            status,
                        });
                    }
                }
            }
        }
        pos = start + 1;
    }
    None
}

fn contains_nested_error_start(slice: &str) -> bool {
    let bytes = slice.as_bytes();
    let mut pos = 0;
    while let Some(rel) = slice[pos..].find("Error ") {
        let start = pos + rel;
        let code_start = start + "Error ".len();
        if code_start + 3 <= bytes.len()
            && bytes[code_start..code_start + 3]
                .iter()
                .all(u8::is_ascii_digit)
            && slice[code_start + 3..].starts_with(", Message: ")
        {
            return true;
        }
        pos = start + 1;
    }
    false
}

fn parse_api_status_token(s: &str) -> Option<String> {
    let b = s.as_bytes();
    if b.len() >= 3 && b[0..3].iter().all(u8::is_ascii_digit) {
        let end = s.find([',', '\n', '\r']).unwrap_or(s.len());
        let token = s[..end].trim_end();
        return (!token.is_empty()).then(|| token.to_string());
    }
    let end = s
        .bytes()
        .take_while(|byte| byte.is_ascii_uppercase() || *byte == b'_')
        .count();
    (end > 0).then(|| s[..end].to_string())
}

/// Match T3's `STATUS_ERROR`:
/// `/(?<![A-Z_])([A-Z_]+) \(code (\d{3})\): (\P{Cc}+)/u`
fn parse_status_error(text: &str) -> Option<ParsedApiError> {
    let bytes = text.as_bytes();
    let mut pos = 0;
    while let Some(rel) = text[pos..].find(" (code ") {
        let paren_idx = pos + rel;
        let code_start = paren_idx + " (code ".len();
        if code_start + 3 <= bytes.len()
            && bytes[code_start..code_start + 3]
                .iter()
                .all(u8::is_ascii_digit)
            && text[code_start + 3..].starts_with("): ")
        {
            // Walk backwards from `paren_idx` to capture `[A-Z_]+`.
            let mut status_start = paren_idx;
            while status_start > 0 {
                let prev = bytes[status_start - 1];
                if prev.is_ascii_uppercase() || prev == b'_' {
                    status_start -= 1;
                } else {
                    break;
                }
            }
            if status_start < paren_idx {
                let status = &text[status_start..paren_idx];
                let http_status: u16 = text[code_start..code_start + 3].parse().ok()?;
                let msg_start = code_start + 3 + "): ".len();
                let msg_end = text[msg_start..]
                    .char_indices()
                    .find(|(_, ch)| ch.is_control())
                    .map(|(i, _)| msg_start + i)
                    .unwrap_or(text.len());
                let message = &text[msg_start..msg_end];
                if !message.is_empty() {
                    return Some(ParsedApiError {
                        http_status,
                        message: message.to_string(),
                        status: status.to_string(),
                    });
                }
            }
        }
        pos = paren_idx + 1;
    }
    None
}

/// Match T3's `QUOTA_EXHAUSTED`: `/\breason"?\s*:\s*"?QUOTA_EXHAUSTED\b/`
fn has_quota_exhausted_reason(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut pos = 0;
    while let Some(rel) = text[pos..].find("reason") {
        let start = pos + rel;
        if start == 0 || !is_word_byte(bytes[start - 1]) {
            let mut i = start + "reason".len();
            if bytes.get(i) == Some(&b'"') {
                i += 1;
            }
            while bytes.get(i).is_some_and(u8::is_ascii_whitespace) {
                i += 1;
            }
            if bytes.get(i) == Some(&b':') {
                i += 1;
                while bytes.get(i).is_some_and(u8::is_ascii_whitespace) {
                    i += 1;
                }
                if bytes.get(i) == Some(&b'"') {
                    i += 1;
                }
                if text[i..].starts_with("QUOTA_EXHAUSTED") {
                    let after = i + "QUOTA_EXHAUSTED".len();
                    if after == bytes.len() || !is_word_byte(bytes[after]) {
                        return true;
                    }
                }
            }
        }
        pos = start + 1;
    }
    false
}

/// Match T3's `INVALID_THINKING_SIGNATURE`:
/// `/\bmessages\.\d+\.content\.\d+(?:\.thinking\.signature: Field required|: Invalid `signature` in `thinking` block)/`
fn has_invalid_thinking_signature(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut pos = 0;
    while let Some(rel) = text[pos..].find("messages.") {
        let start = pos + rel;
        if start == 0 || !is_word_byte(bytes[start - 1]) {
            let mut i = start + "messages.".len();
            let d1 = i;
            while bytes.get(i).is_some_and(u8::is_ascii_digit) {
                i += 1;
            }
            if i > d1 && text[i..].starts_with(".content.") {
                i += ".content.".len();
                let d2 = i;
                while bytes.get(i).is_some_and(u8::is_ascii_digit) {
                    i += 1;
                }
                if i > d2
                    && (text[i..].starts_with(".thinking.signature: Field required")
                        || text[i..].starts_with(": Invalid `signature` in `thinking` block"))
                {
                    return true;
                }
            }
        }
        pos = start + 1;
    }
    false
}

struct VerificationInfo {
    validation_url: Option<String>,
}

/// Match T3's `verificationErrorInfo`: balanced JSON object starting with `{"error":`
/// having `code: 403`, `status: "PERMISSION_DENIED"`, and a `details[]` entry with
/// `@type == "type.googleapis.com/google.rpc.ErrorInfo"`,
/// `domain == "cloudcode-pa.googleapis.com"`, `reason == "VALIDATION_REQUIRED"`.
fn parse_verification_error(text: &str) -> Option<VerificationInfo> {
    let bytes = text.as_bytes();
    let mut pos = 0;
    while let Some(rel) = text[pos..].find('{') {
        let start = pos + rel;
        let mut i = start + 1;
        while bytes.get(i).is_some_and(u8::is_ascii_whitespace) {
            i += 1;
        }
        if text[i..].starts_with("\"error\"") {
            let mut j = i + "\"error\"".len();
            while bytes.get(j).is_some_and(u8::is_ascii_whitespace) {
                j += 1;
            }
            if bytes.get(j) == Some(&b':')
                && let Some(json_slice) = balanced_json_object(text, start)
                && let Ok(parsed) = serde_json::from_str::<Value>(json_slice)
                && let Some(err_obj) = parsed.get("error").and_then(Value::as_object)
            {
                let code_ok = err_obj.get("code").and_then(Value::as_i64) == Some(403);
                let status_ok =
                    err_obj.get("status").and_then(Value::as_str) == Some("PERMISSION_DENIED");
                if code_ok
                    && status_ok
                    && let Some(details) = err_obj.get("details").and_then(Value::as_array)
                {
                    for detail in details {
                        let type_ok = detail.get("@type").and_then(Value::as_str)
                            == Some("type.googleapis.com/google.rpc.ErrorInfo");
                        let domain_ok = detail.get("domain").and_then(Value::as_str)
                            == Some("cloudcode-pa.googleapis.com");
                        let reason_ok = detail.get("reason").and_then(Value::as_str)
                            == Some("VALIDATION_REQUIRED");
                        if type_ok && domain_ok && reason_ok {
                            let validation_url = detail
                                .pointer("/metadata/validation_url")
                                .and_then(Value::as_str)
                                .filter(|url| is_trusted_google_verification_url(url))
                                .map(str::to_string);
                            return Some(VerificationInfo { validation_url });
                        }
                    }
                }
            }
        }
        pos = start + 1;
    }
    None
}

fn balanced_json_object(text: &str, start: usize) -> Option<&str> {
    let mut depth: usize = 0;
    let mut in_string = false;
    let mut escaped = false;
    for (rel_idx, ch) in text[start..].char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' => depth += 1,
            '}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(&text[start..start + rel_idx + 1]);
                }
            }
            _ => {}
        }
    }
    None
}

fn is_trusted_google_verification_url(raw: &str) -> bool {
    if raw.len() > 2048 || raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    let Some(rest) = raw.strip_prefix("https://accounts.google.com/") else {
        return false;
    };
    !rest.is_empty()
}

/// Extract ISO-8601 UTC `resetAt` timestamp from `quotaResetTimeStamp`,
/// `quotaResetDelay`, `retryDelay`, or `"Resets in <duration>"` (in that exact
/// priority order, matching T3's `resetAtFrom`).
pub(in crate::acp) fn reset_at_from(text: &str, now_epoch_ms: Option<i64>) -> Option<String> {
    if let Some(ts) = find_field_value(text, "quotaResetTimeStamp")
        && is_valid_rfc3339_timestamp(ts)
    {
        return Some(ts.to_string());
    }
    let delay_str = find_field_duration(text, "quotaResetDelay")
        .or_else(|| find_field_duration(text, "retryDelay"))
        .or_else(|| find_resets_in_duration(text))?;
    let now = now_epoch_ms?;
    let delay_ms = parse_go_duration_ms(delay_str)?;
    if delay_ms <= 0 {
        return None;
    }
    format_epoch_ms_iso8601(now.checked_add(delay_ms)?)
}

fn find_field_value<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let bytes = text.as_bytes();
    let mut pos = 0;
    while let Some(rel) = text[pos..].find(key) {
        let start = pos + rel;
        if start == 0 || !is_word_byte(bytes[start - 1]) {
            let mut i = start + key.len();
            if bytes.get(i) == Some(&b'"') {
                i += 1;
            }
            while bytes.get(i).is_some_and(u8::is_ascii_whitespace) {
                i += 1;
            }
            if bytes.get(i) == Some(&b':') {
                i += 1;
                while bytes.get(i).is_some_and(u8::is_ascii_whitespace) {
                    i += 1;
                }
                if bytes.get(i) == Some(&b'"') {
                    i += 1;
                }
                let val_start = i;
                while let Some(&b) = bytes.get(i) {
                    if b.is_ascii_whitespace() || matches!(b, b']' | b'"' | b',' | b'}') {
                        break;
                    }
                    i += 1;
                }
                if i > val_start {
                    return Some(&text[val_start..i]);
                }
            }
        }
        pos = start + 1;
    }
    None
}

fn find_field_duration<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let val = find_field_value(text, key)?;
    (parse_go_duration_ms(val).is_some()).then_some(val)
}

fn find_resets_in_duration(text: &str) -> Option<&str> {
    let bytes = text.as_bytes();
    let mut pos = 0;
    while let Some(rel) = text[pos..].find("Resets in ") {
        let start = pos + rel;
        if start == 0 || !is_word_byte(bytes[start - 1]) {
            let dur_start = start + "Resets in ".len();
            if let Some(len) = scan_go_duration_prefix(&text[dur_start..]) {
                let after = dur_start + len;
                let bad_trailing = text[after..]
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_alphanumeric() || c == '_')
                    || (bytes.get(after) == Some(&b'.')
                        && bytes.get(after + 1).is_some_and(u8::is_ascii_digit));
                if !bad_trailing {
                    return Some(&text[dur_start..after]);
                }
            }
        }
        pos = start + 1;
    }
    None
}

fn scan_go_duration_prefix(s: &str) -> Option<usize> {
    let mut offset = 0usize;
    let mut matched_any = false;
    while offset < s.len() {
        let rest = &s[offset..];
        let Some(num_len) = scan_number_prefix(rest) else {
            break;
        };
        let after_num = &rest[num_len..];
        let Some((unit_len, _)) = scan_duration_unit_prefix(after_num) else {
            break;
        };
        offset += num_len + unit_len;
        matched_any = true;
    }
    matched_any.then_some(offset)
}

fn parse_go_duration_ms(s: &str) -> Option<i64> {
    let mut offset = 0usize;
    let mut total_ms = 0.0_f64;
    let mut matched_any = false;
    while offset < s.len() {
        let rest = &s[offset..];
        let num_len = scan_number_prefix(rest)?;
        let amount: f64 = rest[..num_len].parse().ok()?;
        let after_num = &rest[num_len..];
        let (unit_len, unit_ms) = scan_duration_unit_prefix(after_num)?;
        total_ms += amount * unit_ms;
        offset += num_len + unit_len;
        matched_any = true;
    }
    if !matched_any || offset != s.len() || !total_ms.is_finite() || total_ms <= 0.0 {
        return None;
    }
    Some(total_ms.round() as i64)
}

fn scan_number_prefix(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while bytes.get(i).is_some_and(u8::is_ascii_digit) {
        i += 1;
    }
    if i == 0 {
        return None;
    }
    if bytes.get(i) == Some(&b'.') && bytes.get(i + 1).is_some_and(u8::is_ascii_digit) {
        i += 1;
        while bytes.get(i).is_some_and(u8::is_ascii_digit) {
            i += 1;
        }
    }
    Some(i)
}

fn scan_duration_unit_prefix(s: &str) -> Option<(usize, f64)> {
    for (unit, ms) in [
        ("ns", 1e-6),
        ("us", 1e-3),
        ("µs", 1e-3),
        ("μs", 1e-3),
        ("ms", 1.0),
        ("h", 3_600_000.0),
        ("m", 60_000.0),
        ("s", 1_000.0),
    ] {
        if s.starts_with(unit) {
            return Some((unit.len(), ms));
        }
    }
    None
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Validate an RFC 3339 / ISO-8601 timestamp (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)`).
fn is_valid_rfc3339_timestamp(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() < 20 || b.len() > 64 {
        return false;
    }
    if b[4] != b'-'
        || b[7] != b'-'
        || !matches!(b[10], b'T' | b't')
        || b[13] != b':'
        || b[16] != b':'
    {
        return false;
    }
    let Ok(year) = s[0..4].parse::<i32>() else {
        return false;
    };
    let Ok(month) = s[5..7].parse::<u32>() else {
        return false;
    };
    let Ok(day) = s[8..10].parse::<u32>() else {
        return false;
    };
    let Ok(hour) = s[11..13].parse::<u32>() else {
        return false;
    };
    let Ok(min) = s[14..16].parse::<u32>() else {
        return false;
    };
    let Ok(sec) = s[17..19].parse::<u32>() else {
        return false;
    };
    if !(1..=12).contains(&month)
        || day < 1
        || day > days_in_month(year, month)
        || hour > 23
        || min > 59
        || sec > 60
    {
        return false;
    }
    let mut i = 19;
    if b.get(i) == Some(&b'.') {
        i += 1;
        let frac_start = i;
        while b.get(i).is_some_and(u8::is_ascii_digit) {
            i += 1;
        }
        if i == frac_start {
            return false;
        }
    }
    match b.get(i) {
        Some(b'Z' | b'z') => i + 1 == b.len(),
        Some(b'+' | b'-') => {
            if i + 6 != b.len() || b[i + 3] != b':' {
                return false;
            }
            let Ok(tz_h) = s[i + 1..i + 3].parse::<u32>() else {
                return false;
            };
            let Ok(tz_m) = s[i + 4..i + 6].parse::<u32>() else {
                return false;
            };
            tz_h <= 23 && tz_m <= 59
        }
        _ => false,
    }
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Format milliseconds since UNIX epoch as `YYYY-MM-DDTHH:MM:SS.sssZ`.
fn format_epoch_ms_iso8601(epoch_ms: i64) -> Option<String> {
    if epoch_ms < 0 {
        return None;
    }
    let total_secs = epoch_ms / 1_000;
    let millis = (epoch_ms % 1_000) as u32;
    let days = total_secs / 86_400;
    let secs_of_day = (total_secs % 86_400) as u32;
    let hour = secs_of_day / 3_600;
    let min = (secs_of_day % 3_600) / 60;
    let sec = secs_of_day % 60;

    // Howard Hinnant's civil-from-days algorithm (Gregorian proleptic calendar).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = y + if month <= 2 { 1 } else { 0 };
    if !(0..=9999).contains(&year) {
        return None;
    }
    Some(format!(
        "{year:04}-{month:02}-{day:02}T{hour:02}:{min:02}:{sec:02}.{millis:03}Z"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn error_payload(error: &str) -> String {
        format!(
            "\u{000a}$Agent execution terminated due to error.\u{0012}agent executor error: {error}: {error}\n(1) attached stack trace\n  -- stack trace:"
        )
    }

    fn evidence_from_failed_tool(text: &str, reached_model: bool) -> AgyTurnEvidence {
        let mut ev = AgyTurnEvidence::default();
        if reached_model {
            ev.record_agent_chunk("Working on it...", Some("m-pre"));
        }
        ev.record_tool_update(
            &json!({
                "sessionUpdate": "tool_call_update",
                "toolCallId": "call-err-1",
                "status": "failed",
                "rawOutput": { "error": text }
            }),
            "failed",
        );
        ev
    }

    fn json_quota_error(metadata: Value, compact: bool) -> String {
        let response = json!({
            "error": {
                "code": 429,
                "details": [
                    {
                        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                        "domain": "cloudcode-pa.googleapis.com",
                        "metadata": metadata,
                        "reason": "QUOTA_EXHAUSTED",
                    },
                    { "@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "42s" }
                ],
                "message": "Quota exhausted for test model.",
                "status": "RESOURCE_EXHAUSTED",
            }
        });
        let body = if compact {
            serde_json::to_string(&response).unwrap()
        } else {
            serde_json::to_string_pretty(&response).unwrap()
        };
        error_payload(&format!(
            "RESOURCE_EXHAUSTED (code 429): Quota exhausted for test model.\u{001a}HTTP 429 Too Many Requests\n\n{body}\n"
        ))
    }

    fn verification_error(url: Option<&str>, compact: bool) -> String {
        let metadata = match url {
            Some(u) => json!({ "validation_url": u }),
            None => json!({}),
        };
        let response = json!({
            "error": {
                "code": 403,
                "details": [
                    { "@type": "type.googleapis.com/google.rpc.Help", "links": [] },
                    {
                        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                        "domain": "cloudcode-pa.googleapis.com",
                        "metadata": metadata,
                        "reason": "VALIDATION_REQUIRED",
                    }
                ],
                "message": "Verify your account to continue.",
                "status": "PERMISSION_DENIED",
            }
        });
        let body = if compact {
            serde_json::to_string(&response).unwrap()
        } else {
            serde_json::to_string_pretty(&response).unwrap()
        };
        error_payload(&format!(
            "Verification Required\u{0012}PERMISSION_DENIED (code 403): Verify your account to continue.\u{001a}HTTP 403 Forbidden\n\n{body}\n"
        ))
    }

    #[test]
    fn quota_and_rate_limit_fixtures_match_t3_contract() {
        let quota_err = error_payload(
            "Error 429, Message: Quota exhausted for test model., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:42s] map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:googleapis.com metadata:map[quotaResetDelay:3600s quotaResetTimeStamp:soon] reason:QUOTA_EXHAUSTED]]",
        );
        let res = classify_agy_turn_outcome(
            "end_turn",
            &evidence_from_failed_tool(&quota_err, false),
            Some(0),
        )
        .expect("quota error must classify");
        assert_eq!(res.reason, "rate_limit");
        assert_eq!(res.code.as_deref(), Some("RESOURCE_EXHAUSTED"));
        assert_eq!(
            res.message,
            "You have reached your Antigravity quota for this period."
        );
        assert!(res.retryable);
        // Invalid `soon` timestamp falls back to `quotaResetDelay:3600s`, outranking `retryDelay:42s`.
        assert_eq!(res.reset_at.as_deref(), Some("1970-01-01T01:00:00.000Z"));

        // Antigravity 1.5 STATUS (code 429) with `Resets in 4m42s.`
        let status_quota = "\u{0012}nRESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4m42s.";
        let res = classify_agy_turn_outcome(
            "end_turn",
            &evidence_from_failed_tool(status_quota, false),
            Some(0),
        )
        .expect("status quota must classify");
        assert_eq!(res.reason, "rate_limit");
        assert_eq!(res.code.as_deref(), Some("RESOURCE_EXHAUSTED"));
        assert_eq!(res.reset_at.as_deref(), Some("1970-01-01T00:04:42.000Z"));

        // JSON quota error (both pretty-printed and compact)
        for compact in [false, true] {
            let with_ts = json_quota_error(
                json!({ "quotaResetDelay": "3600s", "quotaResetTimeStamp": "2026-11-09T01:05:00Z" }),
                compact,
            );
            let res = classify_agy_turn_outcome(
                "end_turn",
                &evidence_from_failed_tool(&with_ts, false),
                Some(0),
            )
            .expect("json quota with ts");
            assert_eq!(res.reason, "rate_limit");
            assert_eq!(res.code.as_deref(), Some("RESOURCE_EXHAUSTED"));
            assert_eq!(res.reset_at.as_deref(), Some("2026-11-09T01:05:00Z"));

            let with_delay = json_quota_error(json!({ "quotaResetDelay": "3600s" }), compact);
            let res = classify_agy_turn_outcome(
                "end_turn",
                &evidence_from_failed_tool(&with_delay, false),
                Some(0),
            )
            .expect("json quota with delay");
            assert_eq!(res.reset_at.as_deref(), Some("1970-01-01T01:00:00.000Z"));

            let with_retry_only = json_quota_error(json!({}), compact);
            let res = classify_agy_turn_outcome(
                "end_turn",
                &evidence_from_failed_tool(&with_retry_only, false),
                Some(0),
            )
            .expect("json quota with retryDelay fallback");
            assert_eq!(res.reset_at.as_deref(), Some("1970-01-01T00:00:42.000Z"));
        }

        // Plain rate limit (reason:RATE_LIMIT_EXCEEDED + retryDelay:42s)
        let rate_limit = error_payload(
            "Error 429, Message: Resource has been exhausted (e.g. check quota)., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:cloudcode-pa.googleapis.com reason:RATE_LIMIT_EXCEEDED] map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:42s]]",
        );
        let res = classify_agy_turn_outcome(
            "end_turn",
            &evidence_from_failed_tool(&rate_limit, false),
            Some(0),
        )
        .expect("rate limit must classify");
        assert_eq!(res.reason, "rate_limit");
        assert_eq!(res.message, "Resource has been exhausted (e.g. check quota).");
        assert_eq!(res.code.as_deref(), Some("RESOURCE_EXHAUSTED"));
        assert!(res.retryable);
        assert_eq!(res.reset_at.as_deref(), Some("1970-01-01T00:00:42.000Z"));

        // `stopReason: "refusal"` without error text maps to quota `rate_limit`.
        let refusal = classify_agy_turn_outcome("refusal", &AgyTurnEvidence::default(), Some(0))
            .expect("refusal must classify");
        assert_eq!(refusal.reason, "rate_limit");
        assert_eq!(refusal.code.as_deref(), Some("QUOTA_EXHAUSTED"));
        assert!(refusal.retryable);
        assert_eq!(refusal.reset_at, None);
    }

    #[test]
    fn provider_errors_verification_signatures_and_404_match_t3_contract() {
        let invalid_arg = error_payload(
            "Error 400, Message: Request contains an invalid argument., Status: INVALID_ARGUMENT, Details: []",
        );
        let res = classify_agy_turn_outcome(
            "end_turn",
            &evidence_from_failed_tool(&invalid_arg, false),
            Some(0),
        )
        .expect("invalid argument");
        assert_eq!(res.reason, "provider_error");
        assert_eq!(res.code.as_deref(), Some("INVALID_ARGUMENT"));
        assert_eq!(res.message, "Request contains an invalid argument.");
        assert!(!res.retryable);

        let bad_gateway = format!(
            "{}\nThe model is currently unreachable.",
            error_payload(
                "Error 502, Message: Bad Gateway: Failed to connect to backend API, Status: 502 Bad Gateway, Details: []"
            )
        );
        let res = classify_agy_turn_outcome(
            "end_turn",
            &evidence_from_failed_tool(&bad_gateway, false),
            Some(0),
        )
        .expect("502 bad gateway");
        assert_eq!(res.reason, "provider_error");
        assert_eq!(res.message, "Bad Gateway: Failed to connect to backend API");
        assert!(res.retryable);

        // 404 before model answered -> not retryable; after model answered -> retryable.
        for not_found in [
            error_payload("Error 404, Message: Requested entity was not found., Status: NOT_FOUND, Details: []"),
            "\u{0012}7NOT_FOUND (code 404): Requested entity was not found.\u{001a}HTTP 404 Not Found\n\n{\"error\":{\"code\":404,\"message\":\"Requested entity was not found.\",\"status\":\"NOT_FOUND\"}}".to_string(),
        ] {
            let before = classify_agy_turn_outcome(
                "end_turn",
                &evidence_from_failed_tool(&not_found, false),
                Some(0),
            )
            .expect("404 before model");
            assert_eq!(before.reason, "provider_error");
            assert_eq!(before.code.as_deref(), Some("NOT_FOUND"));
            assert!(!before.retryable);

            let after = classify_agy_turn_outcome(
                "end_turn",
                &evidence_from_failed_tool(&not_found, true),
                Some(0),
            )
            .expect("404 after model");
            assert!(after.retryable);
        }

        // Verification error accepts trusted accounts.google.com URLs and rejects untrusted/control URLs.
        let valid_url = "https://accounts.google.com/v3/signin/continue?plt=fixture&flowName=GlifWebSignIn";
        let classic_url = "https://accounts.google.com/signin/continue?sarp=1&scc=1&plt=fixture&flowName=GlifWebSignIn";
        let untrusted_url = "https://accounts.google.com.example.invalid/v3/signin/continue?plt=fixture";
        let ctrl_url = "https://accounts.google.com/v3/signin/continue?plt=fixture\u{0007}";
        for (url, compact, accepted) in [
            (Some(valid_url), false, true),
            (Some(classic_url), true, true),
            (None, false, false),
            (Some(untrusted_url), false, false),
            (Some(ctrl_url), false, false),
        ] {
            let payload = verification_error(url, compact);
            let res = classify_agy_turn_outcome(
                "end_turn",
                &evidence_from_failed_tool(&payload, false),
                Some(0),
            )
            .expect("verification error");
            assert_eq!(res.reason, "provider_error");
            assert_eq!(res.code.as_deref(), Some("VALIDATION_REQUIRED"));
            assert!(!res.retryable);
            assert_eq!(
                res.verification_url.as_deref(),
                if accepted { url } else { None }
            );
        }

        // Saved thinking block with invalid/missing signature marks thread broken.
        for sig_err in [
            error_payload(r#"Error 400, Message: {"type":"error","error":{"type":"invalid_request_error","message":"messages.1.content.0.thinking.signature: Field required"},"request_id":"req_vrtx_test"}, Status: INVALID_ARGUMENT, Details: []"#),
            error_payload(r#"Error 400, Message: {"type":"error","error":{"type":"invalid_request_error","message":"messages.3.content.0: Invalid `signature` in `thinking` block"}}, Status: INVALID_ARGUMENT, Details: []"#),
        ] {
            let res = classify_agy_turn_outcome(
                "end_turn",
                &evidence_from_failed_tool(&sig_err, false),
                Some(0),
            )
            .expect("thinking signature error");
            assert_eq!(res.reason, "provider_error");
            assert_eq!(res.code.as_deref(), Some("INVALID_THINKING_SIGNATURE"));
            assert!(res.thread_broken);
        }
    }

    #[test]
    fn never_classifies_ordinary_reply_text_or_normal_failed_tool() {
        // Model reply quoting the quota notice (T3 QUOTED_NOTICE) must succeed.
        let mut quoted = AgyTurnEvidence::default();
        quoted.record_agent_chunk(
            "Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset in 1 hour.",
            Some("m-1"),
        );
        assert_eq!(classify_agy_turn_outcome("end_turn", &quoted, Some(0)), None);

        // Model reply discussing Error 429 or quoting the prefix mid-sentence must succeed.
        let mut discussed = AgyTurnEvidence::default();
        discussed.record_agent_chunk(
            "When agy fails it prints: Agent execution terminated due to error. Error 429, Message: Quota exhausted., Status: RESOURCE_EXHAUSTED, reason:QUOTA_EXHAUSTED",
            Some("m-2"),
        );
        assert_eq!(
            classify_agy_turn_outcome("end_turn", &discussed, Some(0)),
            None
        );

        // An ordinary failed tool (e.g. failing cargo test) without upstream error patterns must succeed.
        let normal_tool_fail =
            evidence_from_failed_tool("test result: FAILED. 1 passed; 1 failed", true);
        assert_eq!(
            classify_agy_turn_outcome("end_turn", &normal_tool_fail, Some(0)),
            None
        );

        // Explicit termination prefix streamed across chunks in an agent message DOES classify.
        let mut chunked_termination = AgyTurnEvidence::default();
        chunked_termination.record_agent_chunk("Agent execution ", Some("m-err"));
        chunked_termination.record_agent_chunk(
            "terminated due to error. (Error 429, Message: Quota exhausted., Status: RESOURCE_EXHAUSTED, Details: [map[reason:QUOTA_EXHAUSTED metadata:map[quotaResetDelay:120s]]])",
            Some("m-err"),
        );
        let classified = classify_agy_turn_outcome("end_turn", &chunked_termination, Some(0))
            .expect("explicit prefix across chunks must classify");
        assert_eq!(classified.reason, "rate_limit");
        assert_eq!(
            classified.reset_at.as_deref(),
            Some("1970-01-01T00:02:00.000Z")
        );
    }

    #[test]
    fn sanitize_visible_error_text_clips_and_redacts_secrets() {
        let fake_jwt = ["eyJhbGciOiJIUzI1NiJ9", "payload", "sig"].join(".");
        let fake_aiza = ["AIzaSy", "DummyKeyValue1234567890"].concat();
        let fake_sk = ["sk", "live", "dummytest1234567890"].join("-");
        let raw = format!(
            "Upstream failed with Bearer {fake_jwt} and api_key={fake_aiza} and {fake_sk}"
        );
        let sanitized = sanitize_visible_error_text(&raw).expect("sanitized");
        assert!(!sanitized.contains(&fake_jwt));
        assert!(!sanitized.contains(&fake_aiza));
        assert!(!sanitized.contains(&fake_sk));
        assert!(sanitized.contains("[REDACTED_SECRET]"));

        let long = "x".repeat(500);
        let clipped = sanitize_visible_error_text(&long).expect("clipped");
        assert_eq!(clipped.chars().count(), MAX_VISIBLE_ERROR_CHARS);
    }
}
