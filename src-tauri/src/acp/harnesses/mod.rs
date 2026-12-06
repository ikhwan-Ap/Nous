//! Harness driver trait and registry.
//!
//! Each supported local coding CLI (`grok-build`, `cursor-agent`, `agy`)
//! lives in its own submodule so harness-specific work stays file-disjoint.

pub(crate) mod agy;
pub(crate) mod cursor;
pub(crate) mod grok;

use super::{ConfigOptionDto, ModelChoice};
use serde_json::Value;
use std::path::Path;
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AuthChoice {
    Use(&'static str),
    Skip,
    Required,
}

#[derive(Default)]
pub(crate) struct PostCreateSessionOutcome {
    pub(crate) advertised_models: Vec<ModelChoice>,
    pub(crate) config_options: Vec<ConfigOptionDto>,
    pub(crate) clear_selected_model: bool,
}

pub(crate) trait HarnessDriver: Send + Sync {
    fn kind(&self) -> &'static str;
    fn label(&self) -> &'static str;
    fn binary_names(&self) -> &'static [&'static str];
    fn spawn_args(&self) -> &'static [&'static str];
    fn choose_auth(&self, methods: &[String], has_api_key: bool) -> AuthChoice;
    fn auth_hint(&self) -> &'static str;
    fn api_key_env(&self) -> Option<&'static str>;

    fn check_signed_in(&self, _binary: &Path) -> Option<bool> {
        None
    }

    fn post_create_session(
        &self,
        _acp_session_id: &str,
        _created: &Value,
        _desired_model: &str,
        _send_request: &mut dyn FnMut(&str, Value, Duration) -> Result<Value, String>,
    ) -> PostCreateSessionOutcome {
        PostCreateSessionOutcome::default()
    }
}

pub(crate) const ALL_HARNESSES: &[&'static dyn HarnessDriver] = &[
    &grok::GrokDriver,
    &cursor::CursorDriver,
    &agy::AgyDriver,
];

pub(crate) fn driver_named(kind: &str) -> Result<&'static dyn HarnessDriver, &'static str> {
    match kind {
        "grok-build" => Ok(&grok::GrokDriver),
        "cursor-agent" => Ok(&cursor::CursorDriver),
        "agy" => Ok(&agy::AgyDriver),
        "claude-code" => Err("harness_unsupported"),
        _ => Err("harness_unsupported"),
    }
}

pub(crate) fn initial_kind() -> String {
    match std::env::var("NOUS_HARNESS").unwrap_or_default().as_str() {
        "cursor-agent" => "cursor-agent".into(),
        "agy" => "agy".into(),
        "claude-code" => "claude-code".into(),
        _ => "grok-build".into(),
    }
}

#[cfg(test)]
pub(crate) fn choose_auth_method(methods: &[String], api_key_present: bool) -> AuthChoice {
    if api_key_present {
        let grok_choice = grok::GrokDriver.choose_auth(methods, true);
        if matches!(grok_choice, AuthChoice::Use(_)) {
            return grok_choice;
        }
    }
    let cursor_choice = cursor::CursorDriver.choose_auth(methods, api_key_present);
    if matches!(cursor_choice, AuthChoice::Use(_)) {
        return cursor_choice;
    }
    agy::AgyDriver.choose_auth(methods, api_key_present)
}
