// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
// Classification patterns adapted from T3 Code (`AntigravityTurnOutcome.ts`, MIT License).

//! Antigravity (`agy`) turn-outcome error classifier (US-23 / G1).

use crate::acp::protocol::sanitize_visible_error_text;
use serde_json::Value;

const MAX_PAYLOAD: usize = 16_384;
const MAX_ITEMS: usize = 4;
const TERM_PREFIX: &str = "Agent execution terminated due to error";

#[derive(Clone, Debug, Default)]
pub(in crate::acp) struct AgyTurnEvidence {
    pub(in crate::acp) had_activity: bool,
    pub(in crate::acp) failed_tool_texts: Vec<String>,
    pub(in crate::acp) terminating_texts: Vec<String>,
    current_msg_id: Option<String>,
    current_msg_buf: String,
}

impl AgyTurnEvidence {
    pub(in crate::acp) fn clear(&mut self) { *self = Self::default(); }
    pub(in crate::acp) fn mark_activity(&mut self) { self.had_activity = true; }
    pub(in crate::acp) fn record_agent_chunk(&mut self, text: &str, msg_id: Option<&str>) {
        if text.is_empty() { return; }
        self.had_activity = true;
        let same = match (self.current_msg_id.as_deref(), msg_id) {
            (Some(a), Some(b)) => a == b,
            (None, None) => !self.current_msg_buf.is_empty(),
            _ => false,
        };
        if !same { self.flush_segment(); self.current_msg_id = msg_id.map(str::to_string); }
        append_capped(&mut self.current_msg_buf, text);
    }
    pub(in crate::acp) fn record_tool_update(&mut self, update: &Value, status: &str) {
        self.had_activity = true;
        self.flush_segment();
        if matches!(status.trim().to_ascii_lowercase().as_str(), "failed" | "error")
            && let Some(payload) = extract_tool_error(update) { push_cap(&mut self.failed_tool_texts, payload); }
    }
    fn flush_segment(&mut self) {
        let seg = std::mem::take(&mut self.current_msg_buf);
        self.current_msg_id = None;
        if starts_with_term(&seg) { push_cap(&mut self.terminating_texts, seg); }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::acp) struct AgyTurnFailure {
    pub(in crate::acp) reason: &'static str,
    pub(in crate::acp) code: Option<String>,
    pub(in crate::acp) message: String,
    pub(in crate::acp) reset_at: Option<String>,
    pub(in crate::acp) thread_broken: bool,
}

fn fail(reason: &'static str, code: Option<&str>, msg: impl Into<String>, reset_at: Option<String>, thread_broken: bool) -> AgyTurnFailure {
    AgyTurnFailure { reason, code: code.map(str::to_string), message: msg.into(), reset_at, thread_broken }
}

pub(in crate::acp) fn classify_agy_turn_outcome(stop_reason: &str, ev: &AgyTurnEvidence) -> Option<AgyTurnFailure> {
    let stop = stop_reason.trim();
    if stop == "cancelled" { return None; }
    let cur = starts_with_term(&ev.current_msg_buf).then_some(ev.current_msg_buf.as_str());
    let best = ev.failed_tool_texts.iter().rev().map(String::as_str)
        .filter(|t| t.contains(TERM_PREFIX) || is_quota(t) || is_thinking_sig(t) || http_code(t).is_some())
        .chain(cur)
        .chain(ev.terminating_texts.iter().rev().map(String::as_str))
        .next();
    if stop == "refusal" {
        return Some(fail("rate_limit", Some("QUOTA_EXHAUSTED"), "You have reached your Antigravity quota for this period.", best.and_then(extract_reset_ts), false));
    }
    if let Some(t) = best {
        if is_quota(t) {
            let code = if t.contains("RESOURCE_EXHAUSTED") { "RESOURCE_EXHAUSTED" } else if t.contains("RATE_LIMIT_EXCEEDED") { "RATE_LIMIT_EXCEEDED" } else { "QUOTA_EXHAUSTED" };
            return Some(fail("rate_limit", Some(code), "You have reached your Antigravity quota for this period.", extract_reset_ts(t), false));
        }
        if is_thinking_sig(t) {
            return Some(fail("provider_error", Some("INVALID_THINKING_SIGNATURE"), "Antigravity's saved conversation can no longer be sent to the model. The next message starts a fresh Antigravity session.", None, true));
        }
        let code = http_code(t).map(|c| format!("HTTP_{c}"));
        let msg = extract_message(t).unwrap_or_else(|| "Antigravity stopped this turn because of an error.".into());
        return Some(fail("provider_error", code.as_deref(), msg, None, false));
    }
    if stop == "end_turn" && !ev.had_activity {
        return Some(fail("provider_error", Some("EMPTY_TURN"), "Antigravity ended the turn without producing a response.", None, false));
    }
    None
}

fn starts_with_term(s: &str) -> bool {
    s.trim_start_matches(|c: char| c.is_control() || c.is_whitespace() || matches!(c, '$' | '"' | '\'' | '(' | '[' | '{')).starts_with(TERM_PREFIX)
}

fn is_quota(t: &str) -> bool {
    t.contains("QUOTA_EXHAUSTED") || t.contains("RESOURCE_EXHAUSTED") || t.contains("RATE_LIMIT_EXCEEDED") || http_code(t) == Some(429)
}

fn is_thinking_sig(t: &str) -> bool {
    t.contains("INVALID_THINKING_SIGNATURE") || t.contains("thinking.signature: Field required") || t.contains("Invalid `signature` in `thinking`")
}

fn http_code(text: &str) -> Option<u16> {
    for needle in ["Error ", "(code ", "HTTP ", "\"code\": ", "\"code\":"] {
        let mut rest = text;
        while let Some(pos) = rest.find(needle) {
            let b = &rest.as_bytes()[pos + needle.len()..];
            if b.len() >= 3 && b[..3].iter().all(u8::is_ascii_digit) && !b.get(3).is_some_and(u8::is_ascii_digit) {
                let code = ((b[0] - b'0') as u16) * 100 + ((b[1] - b'0') as u16) * 10 + (b[2] - b'0') as u16;
                if (400..=599).contains(&code) { return Some(code); }
            }
            rest = &rest[pos + needle.len()..];
        }
    }
    None
}

fn extract_reset_ts(text: &str) -> Option<String> {
    let mut rest = text;
    while let Some(pos) = rest.find("quotaResetTimeStamp") {
        let after = rest[pos + 19..].trim_start_matches(['"', '\'', ' ', '\t', ':']);
        let end = after.find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ']' | '}' | ')')).unwrap_or(after.len());
        if is_ascii_rfc3339(&after[..end]) { return Some(after[..end].to_string()); }
        rest = &rest[pos + 19..];
    }
    None
}

fn is_ascii_rfc3339(s: &str) -> bool {
    let b = s.as_bytes();
    if !s.is_ascii() || b.len() < 20 || b.len() > 64 { return false; }
    let dig = |r: std::ops::Range<usize>| b[r].iter().all(u8::is_ascii_digit);
    let pair = |i: usize| (b[i] - b'0') * 10 + (b[i + 1] - b'0');
    if !(dig(0..4) && b[4] == b'-' && dig(5..7) && b[7] == b'-' && dig(8..10) && matches!(b[10], b'T' | b't')
        && dig(11..13) && b[13] == b':' && dig(14..16) && b[16] == b':' && dig(17..19))
        || !(1..=12).contains(&pair(5)) || !(1..=31).contains(&pair(8)) || pair(11) > 23 || pair(14) > 59 || pair(17) > 60 { return false; }
    let mut i = 19;
    if b.get(i) == Some(&b'.') {
        i += 1;
        let start = i;
        while i < b.len() && b[i].is_ascii_digit() { i += 1; }
        if i == start || i - start > 9 { return false; }
    }
    match b.get(i) {
        Some(b'Z' | b'z') => i + 1 == b.len(),
        Some(b'+' | b'-') => i + 6 == b.len() && dig(i + 1..i + 3) && b[i + 3] == b':' && dig(i + 4..i + 6),
        _ => false,
    }
}

fn extract_message(text: &str) -> Option<String> {
    if let Some(pos) = text.find("Message:") {
        let rest = &text[pos + 8..];
        let end = [", Status:", ", Details:", "\n"].iter().filter_map(|d| rest.find(d)).min().unwrap_or(rest.len());
        return sanitize_visible_error_text(&rest[..end]);
    }
    if let Some(pos) = text.find("): ") {
        let rest = &text[pos + 3..];
        return sanitize_visible_error_text(&rest[..rest.find('\n').unwrap_or(rest.len())]);
    }
    let after = text.find(TERM_PREFIX).map_or(text, |p| &text[p + TERM_PREFIX.len()..]);
    sanitize_visible_error_text(after.trim_start_matches(|c: char| c.is_whitespace() || matches!(c, '.' | ':' | '-')))
}

fn extract_tool_error(update: &Value) -> Option<String> {
    fn walk(v: &Value, out: &mut String, d: u8) {
        if d > 4 || out.len() >= MAX_PAYLOAD { return; }
        match v {
            Value::String(s) if !s.trim().is_empty() => { if !out.is_empty() { append_capped(out, "\n"); } append_capped(out, s.trim()); }
            Value::Array(xs) => for x in xs.iter().take(16) { walk(x, out, d + 1); },
            Value::Object(m) => for k in ["error", "message", "text", "content", "details", "output"] { if let Some(x) = m.get(k) { walk(x, out, d + 1); } },
            _ => {}
        }
    }
    let mut out = String::new();
    for k in ["rawOutput", "error", "message", "content"] { if let Some(v) = update.get(k) { walk(v, &mut out, 0); } }
    (!out.is_empty()).then_some(out)
}

fn append_capped(dst: &mut String, src: &str) {
    let mut end = src.len().min(MAX_PAYLOAD.saturating_sub(dst.len()));
    while end > 0 && !src.is_char_boundary(end) { end -= 1; }
    dst.push_str(&src[..end]);
}

fn push_cap(items: &mut Vec<String>, item: String) {
    if items.len() >= MAX_ITEMS { items.remove(0); }
    items.push(item);
}

#[cfg(test)]
mod http_code_tests {
    use super::http_code;

    #[test]
    fn http_code_rejects_longer_digit_runs() {
        assert_eq!(http_code("tool failed: Error 5001 while parsing"), None);
        assert_eq!(http_code("HTTP 4290"), None);
        assert_eq!(http_code("Error 429, Message: Quota exhausted"), Some(429));
        assert_eq!(http_code("HTTP 503"), Some(503));
    }
}
