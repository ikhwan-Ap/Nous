//! Harness driver trait and registry.
//!
//! Each supported local coding CLI (`grok-build`, `cursor-agent`, `agy`,
//! `claude-code`) lives in its own submodule so harness-specific work stays
//! file-disjoint.

pub(crate) mod antigravity;
pub(crate) mod claude;
pub(crate) mod cursor;
pub(crate) mod grok;

use super::provider_env::HarnessPolicy;
use super::{ConfigOptionDto, ModelChoice};
use crate::settings_store::ProviderSettings;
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

    /// Effective driver-owned spawn arguments for a provider configuration.
    /// Defaults to [`Self::spawn_args`]; drivers such as `claude-code` can add
    /// policy flags (e.g. `--hide-claude-auth`) based on provider settings.
    fn spawn_args_for_settings(&self, _settings: &ProviderSettings) -> Vec<String> {
        self.spawn_args().iter().map(|s| (*s).to_string()).collect()
    }

    /// Timeout for ACP `session/load` / `session/resume` (default 90 s per T3;
    /// `claude-code` uses 180 s because long Claude replays can take 100–170 s).
    fn session_load_timeout(&self) -> Duration {
        Duration::from_secs(90)
    }

    /// Timeout for ACP `session/new` initialization (default 90 s per T3).
    fn session_new_timeout(&self) -> Duration {
        Duration::from_secs(90)
    }

    /// Whether this harness prefers `session/resume` over `session/load` when
    /// both are advertised (US-23 / G7; matches T3 `AntigravityAdapterV2.preferResumeSession`).
    fn prefer_session_resume(&self) -> bool {
        false
    }

    fn choose_auth(&self, methods: &[String], has_api_key: bool) -> AuthChoice;
    fn auth_hint(&self) -> &'static str;
    fn api_key_env(&self) -> Option<&'static str>;

    fn check_signed_in(&self, _binary: &Path) -> Option<bool> {
        None
    }

    /// Historical `session/load` lines rehydrate local thread state and must not
    /// post a second durable activity. The default treats the load window and an
    /// explicit `_meta.replay` flag as replay. Harness overrides stay additive.
    fn is_replay_update(&self, update: &Value, is_loading_session: bool) -> bool {
        is_loading_session || update_meta_flag(update, "replay")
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

    /// Enforce driver-owned wire safety invariants after `session/load`
    /// (e.g., `claude-code` downgrades a resumed `bypassPermissions` session
    /// back to `"default"` on the wire before returning `"waiting"`).
    fn post_load_session(
        &self,
        _acp_session_id: &str,
        _loaded: &Value,
        _config_options: &mut [ConfigOptionDto],
        _send_request: &mut dyn FnMut(&str, Value, Duration) -> Result<Value, String>,
    ) {
    }

    /// Normalize or filter `configOptions` (e.g. `agy` `"third-party via agy"`
    /// badges and optional hide policy) across `session/new`, `acp_set_option`
    /// responses, and `config_option_update` notifications (v2.4 `H6`).
    fn normalize_config_options(
        &self,
        raw: &[ConfigOptionDto],
        _policy: &HarnessPolicy,
    ) -> Vec<ConfigOptionDto> {
        raw.to_vec()
    }

    /// Validate whether a model identifier is syntactically acceptable to this
    /// harness driver (v2.4 `H6`).
    fn accept_model(&self, id: &str) -> bool {
        id.is_empty() || id == "default" || cursor::model_id_ok(id)
    }
}

pub(crate) const ALL_HARNESSES: &[&'static dyn HarnessDriver] = &[
    &grok::GrokDriver,
    &cursor::CursorDriver,
    &antigravity::AgyDriver,
    &claude::ClaudeDriver,
];

pub(crate) fn driver_named(kind: &str) -> Result<&'static dyn HarnessDriver, &'static str> {
    match kind {
        "grok-build" => Ok(&grok::GrokDriver),
        "cursor-agent" => Ok(&cursor::CursorDriver),
        "agy" => Ok(&antigravity::AgyDriver),
        "claude-code" => Ok(&claude::ClaudeDriver),
        _ => Err("harness_unsupported"),
    }
}

pub(crate) fn update_meta_flag(update: &Value, key: &str) -> bool {
    update
        .get("_meta")
        .and_then(|meta| meta.get(key))
        .and_then(Value::as_bool)
        == Some(true)
}

/// Explicit `NOUS_HARNESS=grok-build|agy|cursor-agent|claude-code` are honored.
/// Unset, empty, whitespace, and unknown values fall back to `cursor-agent`.
pub(crate) fn initial_kind() -> String {
    initial_kind_from(std::env::var("NOUS_HARNESS").ok().as_deref())
}

pub(crate) fn initial_kind_from(raw: Option<&str>) -> String {
    match raw.unwrap_or("").trim() {
        "grok-build" => "grok-build".into(),
        "agy" => "agy".into(),
        "cursor-agent" => "cursor-agent".into(),
        "claude-code" => "claude-code".into(),
        _ => "cursor-agent".into(),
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
    antigravity::AgyDriver.choose_auth(methods, api_key_present)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn all_harnesses_spawn_args_exclude_login() {
        assert!(!ALL_HARNESSES.is_empty());
        for driver in ALL_HARNESSES {
            for arg in driver.spawn_args() {
                let lower = arg.to_ascii_lowercase();
                assert_ne!(lower.as_str(), "login", "{}", driver.kind());
                assert_ne!(lower.as_str(), "--login", "{}", driver.kind());
                assert!(
                    !lower.contains("login"),
                    "{} spawn_args must not carry a login argument: {arg}",
                    driver.kind()
                );
            }
            let mut settings = ProviderSettings::default_for(driver.kind());
            if driver.kind() == "claude-code" {
                settings.claude_api_key_only = true;
            }
            for arg in driver.spawn_args_for_settings(&settings) {
                let lower = arg.to_ascii_lowercase();
                assert_ne!(lower.as_str(), "login", "{}", driver.kind());
                assert_ne!(lower.as_str(), "--login", "{}", driver.kind());
                assert!(
                    !lower.contains("login"),
                    "{} spawn_args_for_settings must not carry a login argument: {arg}",
                    driver.kind()
                );
            }
        }
    }

    #[test]
    fn per_harness_session_timeouts_keep_default_and_raise_claude() {
        assert_eq!(
            driver_named("cursor-agent")
                .expect("cursor")
                .session_load_timeout(),
            Duration::from_secs(90)
        );
        assert_eq!(
            driver_named("agy").expect("agy").session_load_timeout(),
            Duration::from_secs(90)
        );
        assert_eq!(
            driver_named("grok-build")
                .expect("grok")
                .session_load_timeout(),
            Duration::from_secs(90)
        );
        assert_eq!(
            driver_named("claude-code")
                .expect("claude")
                .session_load_timeout(),
            Duration::from_secs(180)
        );
        assert_eq!(
            driver_named("cursor-agent")
                .expect("cursor")
                .session_new_timeout(),
            Duration::from_secs(90)
        );
        assert_eq!(
            driver_named("agy").expect("agy").session_new_timeout(),
            Duration::from_secs(90)
        );
        assert_eq!(
            driver_named("claude-code")
                .expect("claude")
                .session_new_timeout(),
            Duration::from_secs(90)
        );
    }

    #[test]
    fn initial_kind_falls_back_to_cursor_agent() {
        assert_eq!(initial_kind_from(None), "cursor-agent");
        assert_eq!(initial_kind_from(Some("")), "cursor-agent");
        assert_eq!(initial_kind_from(Some("   \t")), "cursor-agent");
        assert_eq!(initial_kind_from(Some("unknown-harness")), "cursor-agent");
        assert_eq!(initial_kind_from(Some("grok-build")), "grok-build");
        assert_eq!(initial_kind_from(Some(" agy ")), "agy");
        assert_eq!(initial_kind_from(Some("cursor-agent")), "cursor-agent");
        assert_eq!(initial_kind_from(Some("claude-code")), "claude-code");
        if std::env::var("NOUS_HARNESS")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .is_none()
        {
            assert_eq!(initial_kind(), "cursor-agent");
        }
    }

    #[test]
    fn default_replay_predicate_uses_load_window_or_meta_replay() {
        let plain = json!({ "sessionUpdate": "tool_call_update" });
        assert!(!grok::GrokDriver.is_replay_update(&plain, false));
        assert!(antigravity::AgyDriver.is_replay_update(&plain, true));
        let flagged = json!({ "_meta": { "replay": true }, "sessionUpdate": "plan" });
        assert!(grok::GrokDriver.is_replay_update(&flagged, false));
        assert!(!antigravity::AgyDriver.is_replay_update(&json!({ "_meta": { "isReplay": true } }), false));
    }
}
