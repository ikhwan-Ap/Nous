// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Antigravity (`agy acp`) interactive desk harness driver (WP-06b).
//!
//! Owns binary discovery, `configOptions` negotiation (`model`, `mode`,
//! `thought_level`), `OQ-2` visibility/badge/never-default rules for third-party
//! `claude-*` models, and `OQ-5` `authMode` + `GEMINI_API_KEY` selection.
//!
//! Strictly an interactive ACP desk harness (never a K2 adapter) and never
//! spawns interactive login or touches private CLI auth files.

pub(crate) mod policy;
pub(in crate::acp) mod turn_outcome;

use policy::{
    agy_auth_mode_from_env, apply_agy_third_party_model_policy, badge_agy_third_party_label,
    is_third_party_agy_model_id,
};
use super::super::protocol::clip;
use super::super::provider_env::HarnessPolicy;
use super::super::{parse_session_config_options, ConfigOptionDto, ModelChoice};
use super::{AuthChoice, HarnessDriver, PostCreateSessionOutcome};
use crate::settings_store::AuthMode;
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;

pub(crate) struct AgyDriver;

/// Validate an `agy` model identifier syntactically (Decision 7: no flags,
/// whitespace, control chars, or shell metacharacters).
pub(crate) fn agy_model_id_ok(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && !value.starts_with('-')
        && !value.contains("--")
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(
                    byte,
                    b'.' | b'_' | b'-' | b':' | b'/' | b'[' | b']' | b'=' | b','
                )
        })
}

/// Optional `NOUS_AGY_MODEL` startup preference. Never introduces a `claude-*` default (`OQ-2`).
pub(crate) fn agy_model_from_env() -> String {
    let configured = std::env::var("NOUS_AGY_MODEL").unwrap_or_default();
    let trimmed = configured.trim();
    if agy_model_id_ok(trimmed) && !is_third_party_agy_model_id(trimmed) {
        trimmed.to_string()
    } else {
        String::new()
    }
}

/// Check whether `chosen` is syntactically valid and advertised by `agy`.
/// Explicit operator picks of advertised `claude-*` models are permitted (`OQ-2`).
pub(crate) fn accept_agy_model(chosen: &str, advertised: &[ModelChoice]) -> bool {
    if chosen.is_empty() || chosen == "default" {
        return true;
    }
    agy_model_id_ok(chosen)
        && (advertised.is_empty() || advertised.iter().any(|item| item.id == chosen))
}

/// Extract advertised `agy` models, preferring `configOptions` (`model`) so IDs match
/// `session/set_config_option`, and falling back to `/models/availableModels`.
pub(crate) fn read_agy_models(
    created: &Value,
    config_options: &[ConfigOptionDto],
) -> Vec<ModelChoice> {
    let mut out: Vec<ModelChoice> = Vec::new();
    for option in config_options {
        if option.id != "model" && option.category != "model" {
            continue;
        }
        for choice in option.options.iter().take(64) {
            if !agy_model_id_ok(&choice.id) || out.iter().any(|item| item.id == choice.id) {
                continue;
            }
            out.push(ModelChoice {
                id: choice.id.clone(),
                label: clip(&badge_agy_third_party_label(&choice.id, &choice.label), 80),
            });
        }
    }
    if !out.is_empty() {
        return out;
    }
    let listed = created
        .pointer("/models/availableModels")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for item in listed.iter().take(32) {
        let Some(id) = item
            .get("modelId")
            .or_else(|| item.get("id"))
            .and_then(Value::as_str)
            .map(str::trim)
        else {
            continue;
        };
        if !agy_model_id_ok(id) || out.iter().any(|choice| choice.id == id) {
            continue;
        }
        let label = item
            .get("name")
            .or_else(|| item.get("label"))
            .and_then(Value::as_str)
            .unwrap_or(id);
        out.push(ModelChoice {
            id: id.to_string(),
            label: clip(&badge_agy_third_party_label(id, label), 80),
        });
    }
    out
}

/// Extract the server's reported current model id from `configOptions` or `/models/currentModelId`.
pub(crate) fn reported_agy_current_model(
    created: &Value,
    config_options: &[ConfigOptionDto],
) -> Option<String> {
    config_options
        .iter()
        .find(|opt| opt.id == "model" || opt.category == "model")
        .and_then(|opt| opt.current_value.clone())
        .or_else(|| {
            created
                .pointer("/models/currentModelId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && agy_model_id_ok(s))
                .map(str::to_string)
        })
}

/// Pick the first advertised non-`claude-*` model choice (preferring Gemini models first).
/// Never returns a `claude-*` identifier (`OQ-2`).
fn pick_non_claude_default_model(
    config_options: &[ConfigOptionDto],
    advertised_models: &[ModelChoice],
) -> Option<String> {
    let from_config: Vec<&str> = config_options
        .iter()
        .find(|opt| opt.id == "model" || opt.category == "model")
        .map(|opt| opt.options.iter().map(|c| c.id.as_str()).collect())
        .unwrap_or_default();
    let candidates: Vec<&str> = if !from_config.is_empty() {
        from_config
    } else {
        advertised_models.iter().map(|m| m.id.as_str()).collect()
    };

    candidates
        .iter()
        .copied()
        .find(|id| {
            agy_model_id_ok(id)
                && !is_third_party_agy_model_id(id)
                && id.trim().to_ascii_lowercase().starts_with("gemini")
        })
        .or_else(|| {
            candidates
                .iter()
                .copied()
                .find(|id| agy_model_id_ok(id) && !is_third_party_agy_model_id(id))
        })
        .map(str::to_string)
}

fn merge_response_config_options(config_options: &mut Vec<ConfigOptionDto>, response: &Value) {
    let parsed = parse_session_config_options(response);
    if !parsed.is_empty() {
        *config_options = parsed;
    }
}

fn remember_model_selection(config_options: &mut [ConfigOptionDto], model_id: &str) {
    for opt in config_options.iter_mut() {
        if opt.id == "model" || opt.category == "model" {
            opt.current_value = Some(model_id.to_string());
        }
    }
}

impl AgyDriver {
    /// Choose an ACP auth method honoring visible `authMode` (`OQ-5` `default, owner skipped`):
    /// - `CliLogin`: `oauth-personal` -> `oauth-business` -> `agent-platform` -> `cached_token`
    ///   -> `gemini-api-key` (only if `has_api_key`).
    /// - `ApiKey`: `gemini-api-key` (when `has_api_key`) before `oauth-*` / cached login.
    pub(crate) fn choose_auth_with_mode(
        &self,
        methods: &[String],
        has_api_key: bool,
        auth_mode: AuthMode,
    ) -> AuthChoice {
        let has_method = |target: &str| methods.iter().any(|candidate| candidate == target);
        match auth_mode {
            AuthMode::ApiKey => {
                if has_api_key && has_method("gemini-api-key") {
                    return AuthChoice::Use("gemini-api-key");
                }
                for method in [
                    "oauth-personal",
                    "oauth-business",
                    "agent-platform",
                    "cached_token",
                ] {
                    if has_method(method) {
                        return AuthChoice::Use(method);
                    }
                }
            }
            AuthMode::CliLogin => {
                for method in [
                    "oauth-personal",
                    "oauth-business",
                    "agent-platform",
                    "cached_token",
                ] {
                    if has_method(method) {
                        return AuthChoice::Use(method);
                    }
                }
                if has_api_key && has_method("gemini-api-key") {
                    return AuthChoice::Use("gemini-api-key");
                }
            }
        }
        if methods.is_empty() {
            return AuthChoice::Skip;
        }
        AuthChoice::Required
    }

    /// Passive sign-in check for `agy` (zero `agy` subprocess spawn, zero
    /// `~/.gemini` reads): returns `Some(true)` only when the binary file exists
    /// and a non-empty `GEMINI_API_KEY` override is present; otherwise `None`.
    pub(crate) fn check_signed_in_with_env(
        &self,
        binary: &Path,
        api_key: Option<&str>,
    ) -> Option<bool> {
        if !binary.is_file() {
            return None;
        }
        api_key
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|_| true)
    }
}

impl HarnessDriver for AgyDriver {
    fn kind(&self) -> &'static str {
        "agy"
    }

    fn label(&self) -> &'static str {
        "Antigravity"
    }

    fn binary_names(&self) -> &'static [&'static str] {
        &["agy"]
    }

    fn spawn_args(&self) -> &'static [&'static str] {
        &["acp"]
    }

    fn prefer_session_resume(&self) -> bool {
        true
    }

    fn choose_auth(&self, methods: &[String], has_api_key: bool) -> AuthChoice {
        let mode = agy_auth_mode_from_env(|k| std::env::var(k).ok()).unwrap_or(AuthMode::CliLogin);
        self.choose_auth_with_mode(methods, has_api_key, mode)
    }

    fn auth_hint(&self) -> &'static str {
        "agy acp --login"
    }

    fn api_key_env(&self) -> Option<&'static str> {
        Some("GEMINI_API_KEY")
    }

    fn check_signed_in(&self, binary: &Path) -> Option<bool> {
        let api_key = std::env::var("GEMINI_API_KEY").ok();
        self.check_signed_in_with_env(binary, api_key.as_deref())
    }

    fn post_create_session(
        &self,
        acp_session_id: &str,
        created: &Value,
        desired_model: &str,
        send_request: &mut dyn FnMut(&str, Value, Duration) -> Result<Value, String>,
    ) -> PostCreateSessionOutcome {
        let mut config_options = parse_session_config_options(created);
        let advertised_models = read_agy_models(created, &config_options);
        let mut clear_selected_model = false;
        let mut explicit_pick_applied = false;
        let desired = desired_model.trim();

        if !desired.is_empty() && desired != "default" {
            if accept_agy_model(desired, &advertised_models) {
                match send_request(
                    "session/set_config_option",
                    json!({
                        "sessionId": acp_session_id,
                        "configId": "model",
                        "value": desired,
                    }),
                    Duration::from_secs(15),
                ) {
                    Ok(resp) => {
                        merge_response_config_options(&mut config_options, &resp);
                        remember_model_selection(&mut config_options, desired);
                        explicit_pick_applied = true;
                    }
                    Err(_) => {
                        clear_selected_model = true;
                    }
                }
            } else {
                clear_selected_model = true;
            }
        }

        // OQ-2 / H6 wire-level never-default guard: when no explicit operator model
        // was applied and the session defaulted to a third-party `claude-*` model (or
        // omitted currentValue while listing `claude-*` first), switch on the wire to
        // the first advertised non-`claude-*` Gemini choice. Never send `claude-*` here.
        if !explicit_pick_applied {
            let current = reported_agy_current_model(created, &config_options);
            let first_choice_is_claude = config_options
                .iter()
                .find(|opt| opt.id == "model" || opt.category == "model")
                .and_then(|opt| opt.options.first())
                .map(|choice| choice.id.as_str())
                .or_else(|| advertised_models.first().map(|m| m.id.as_str()))
                .is_some_and(is_third_party_agy_model_id);
            let needs_safe_default = current.as_deref().is_some_and(is_third_party_agy_model_id)
                || (current.is_none() && first_choice_is_claude);

            if needs_safe_default {
                if let Some(safe_model) =
                    pick_non_claude_default_model(&config_options, &advertised_models)
                {
                    match send_request(
                        "session/set_config_option",
                        json!({
                            "sessionId": acp_session_id,
                            "configId": "model",
                            "value": safe_model,
                        }),
                        Duration::from_secs(15),
                    ) {
                        Ok(resp) => {
                            let resp_opts = parse_session_config_options(&resp);
                            let server_still_claude = resp_opts
                                .iter()
                                .find(|opt| opt.id == "model" || opt.category == "model")
                                .and_then(|opt| opt.current_value.as_deref())
                                .is_some_and(is_third_party_agy_model_id);
                            if !resp_opts.is_empty() {
                                config_options = resp_opts;
                            }
                            if server_still_claude {
                                clear_selected_model = true;
                            } else {
                                remember_model_selection(&mut config_options, &safe_model);
                            }
                        }
                        Err(_) => {
                            // Leave wire `config_options` intact so `AcpRuntime` sees the
                            // failed override and fails closed with `no_default_model`.
                            clear_selected_model = true;
                        }
                    }
                } else {
                    // Only `claude-*` models were advertised; never default to them.
                    clear_selected_model = true;
                }
            }
        }

        // Return wire-state `config_options` directly; `AcpRuntime` enforces the
        // `no_default_model` wire guard before applying the effective SettingsStore
        // `HarnessPolicy` via `normalize_config_options`.
        PostCreateSessionOutcome {
            advertised_models,
            config_options,
            clear_selected_model,
        }
    }

    fn normalize_config_options(
        &self,
        raw: &[ConfigOptionDto],
        policy: &HarnessPolicy,
    ) -> Vec<ConfigOptionDto> {
        apply_agy_third_party_model_policy(raw, policy)
    }

    fn accept_model(&self, id: &str) -> bool {
        id.is_empty() || id == "default" || agy_model_id_ok(id)
    }
}

/// Evaluate OQ-2 fail-closed safe-default guarantee against **wire-state**
/// `outcome` (MUST run BEFORE `normalize_options_for_harness` so local hiding
/// cannot rewrite `current_value` to mask a failed wire override).
pub(in crate::acp) fn agy_missing_non_claude_default(
    harness: &str,
    desired_model: &str,
    created: &Value,
    outcome: &PostCreateSessionOutcome,
) -> bool {
    if harness != "agy" {
        return false;
    }
    let desired = desired_model.trim();
    let explicit_pick_succeeded =
        !desired.is_empty() && desired != "default" && !outcome.clear_selected_model;
    if explicit_pick_succeeded {
        return false;
    }
    let raw_created_opts = parse_session_config_options(created);
    let model_opt = outcome
        .config_options
        .iter()
        .find(|opt| opt.id == "model" || opt.category == "model");
    if let Some(opt) = model_opt {
        if opt
            .current_value
            .as_deref()
            .is_some_and(is_third_party_agy_model_id)
        {
            return true;
        }
        if !opt.options.is_empty()
            && opt
                .options
                .iter()
                .all(|choice| is_third_party_agy_model_id(&choice.id))
        {
            return true;
        }
        if opt.current_value.is_none() {
            if opt
                .options
                .first()
                .is_some_and(|choice| is_third_party_agy_model_id(&choice.id))
            {
                return true;
            }
            if reported_agy_current_model(created, &raw_created_opts)
                .as_deref()
                .is_some_and(is_third_party_agy_model_id)
            {
                return true;
            }
        }
    } else {
        if !outcome.advertised_models.is_empty()
            && outcome
                .advertised_models
                .iter()
                .all(|choice| is_third_party_agy_model_id(&choice.id))
        {
            return true;
        }
        if outcome.clear_selected_model
            && (reported_agy_current_model(created, &raw_created_opts)
                .as_deref()
                .is_some_and(is_third_party_agy_model_id)
                || outcome
                    .advertised_models
                    .first()
                    .is_some_and(|choice| is_third_party_agy_model_id(&choice.id)))
        {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::policy::THIRD_PARTY_AGY_BADGE;
    use super::*;
    use std::path::Path;

    fn agy_fixture_session_result() -> Value {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../src/integrations/antigravity/__fixtures__/agy-init-new.jsonl");
        let raw = std::fs::read_to_string(path).expect("agy wire fixture");
        let line = raw
            .lines()
            .find(|line| line.contains("\"configOptions\"") && line.contains("\"thought_level\""))
            .expect("agy session/new result line");
        let parsed: Value = serde_json::from_str(line).expect("fixture json");
        parsed.get("result").cloned().unwrap_or(Value::Null)
    }

    #[test]
    fn agy_spawn_args_and_api_key_env_obey_item_11b_and_byok() {
        assert_eq!(AgyDriver.spawn_args(), &["acp"]);
        assert!(!AgyDriver
            .spawn_args()
            .iter()
            .any(|arg| arg.to_ascii_lowercase().contains("login")));
        assert_eq!(AgyDriver.api_key_env(), Some("GEMINI_API_KEY"));
        assert_eq!(AgyDriver.kind(), "agy");
        assert_eq!(AgyDriver.label(), "Antigravity");
    }

    #[test]
    fn agy_post_create_session_parses_fixture_and_badges_third_party_models() {
        let created = agy_fixture_session_result();
        let mut calls: Vec<(String, Value)> = Vec::new();
        let outcome = AgyDriver.post_create_session(
            "agy-sess-1",
            &created,
            "",
            &mut |method, params, _| {
                calls.push((method.to_string(), params));
                Ok(json!({}))
            },
        );

        // Already defaulted to `gemini-4-neon`, so zero wire override calls needed.
        assert!(calls.is_empty(), "unexpected wire calls: {calls:?}");
        assert!(!outcome.clear_selected_model);

        let ids: Vec<&str> = outcome
            .config_options
            .iter()
            .map(|opt| opt.id.as_str())
            .collect();
        assert_eq!(ids, ["model", "thought_level", "mode"]);

        let normalized =
            AgyDriver.normalize_config_options(&outcome.config_options, &HarnessPolicy::default());
        let model_opt = normalized
            .iter()
            .find(|opt| opt.id == "model")
            .expect("model option");
        assert_eq!(model_opt.current_value.as_deref(), Some("gemini-4-neon"));

        // OQ-2 default: `claude-*` choices stay visible and badged `"third-party via agy"`
        // once `normalize_config_options` applies the effective policy.
        for claude_id in ["claude-opus-5-5", "claude-sonnet-5-5"] {
            let choice = model_opt
                .options
                .iter()
                .find(|c| c.id == claude_id)
                .unwrap_or_else(|| panic!("expected {claude_id} to remain visible by default"));
            assert_eq!(choice.description.as_deref(), Some(THIRD_PARTY_AGY_BADGE));
        }
        // Native Gemini models do NOT carry the third-party badge.
        let gemini_choice = model_opt
            .options
            .iter()
            .find(|c| c.id == "gemini-4-neon")
            .expect("gemini-4-neon");
        assert_eq!(gemini_choice.description, None);

        // Advertised models match configOptions ids and badge claude-* labels.
        assert!(outcome
            .advertised_models
            .iter()
            .any(|m| m.id == "gemini-4-neon" && !m.label.contains(THIRD_PARTY_AGY_BADGE)));
        assert!(outcome
            .advertised_models
            .iter()
            .any(|m| m.id == "claude-sonnet-5-5" && m.label.contains(THIRD_PARTY_AGY_BADGE)));

        // Thought level & mode options parsed accurately.
        let thought = outcome
            .config_options
            .iter()
            .find(|opt| opt.id == "thought_level")
            .expect("thought_level");
        assert_eq!(thought.current_value.as_deref(), Some("high"));
        assert_eq!(thought.options.len(), 4);

        let mode = outcome
            .config_options
            .iter()
            .find(|opt| opt.id == "mode")
            .expect("mode");
        assert_eq!(mode.current_value.as_deref(), Some("default"));
        assert_eq!(mode.options.len(), 4);

        // Explicit operator pick of advertised `claude-*` model is permitted (`OQ-2`).
        let mut pick_calls: Vec<(String, Value)> = Vec::new();
        let picked = AgyDriver.post_create_session(
            "agy-sess-1",
            &created,
            "claude-sonnet-5-5",
            &mut |method, params, _| {
                pick_calls.push((method.to_string(), params));
                Ok(json!({}))
            },
        );
        assert_eq!(pick_calls.len(), 1);
        assert_eq!(pick_calls[0].0, "session/set_config_option");
        assert_eq!(pick_calls[0].1["configId"], "model");
        assert_eq!(pick_calls[0].1["value"], "claude-sonnet-5-5");
        assert!(!picked.clear_selected_model);

        // Unadvertised or flag-shaped desired models are rejected without wire calls.
        let mut bad_calls = 0usize;
        for bad in ["unlisted-model", "--dangerously-skip-permissions", "bad space"] {
            let rejected = AgyDriver.post_create_session(
                "agy-sess-1",
                &created,
                bad,
                &mut |_, _, _| {
                    bad_calls += 1;
                    Ok(json!({}))
                },
            );
            assert!(rejected.clear_selected_model, "{bad}");
        }
        assert_eq!(bad_calls, 0);
    }

    #[test]
    fn agy_never_defaults_to_claude_on_wire_and_handles_claude_only_fail_closed() {
        let mut claude_default = agy_fixture_session_result();
        claude_default["configOptions"][0]["currentValue"] = json!("claude-opus-5-5");

        let mut calls: Vec<(String, Value)> = Vec::new();
        let outcome = AgyDriver.post_create_session(
            "agy-sess-2",
            &claude_default,
            "",
            &mut |method, params, _| {
                calls.push((method.to_string(), params));
                Ok(json!({}))
            },
        );
        assert_eq!(
            calls.len(),
            1,
            "must send exactly one session/set_config_option to replace claude-* default"
        );
        assert_eq!(calls[0].0, "session/set_config_option");
        assert_eq!(calls[0].1["sessionId"], "agy-sess-2");
        assert_eq!(calls[0].1["configId"], "model");
        assert_eq!(calls[0].1["value"], "gemini-4-neon");
        assert!(!is_third_party_agy_model_id(
            calls[0].1["value"].as_str().unwrap()
        ));
        assert!(!outcome.clear_selected_model);
        let model_opt = outcome
            .config_options
            .iter()
            .find(|opt| opt.id == "model")
            .unwrap();
        assert_eq!(model_opt.current_value.as_deref(), Some("gemini-4-neon"));
        // Effective default policy keeps claude-* choices visible and badged.
        let normalized =
            AgyDriver.normalize_config_options(&outcome.config_options, &HarnessPolicy::default());
        let norm_model = normalized.iter().find(|opt| opt.id == "model").unwrap();
        assert_eq!(
            norm_model
                .options
                .iter()
                .find(|c| c.id == "claude-opus-5-5")
                .and_then(|c| c.description.as_deref()),
            Some(THIRD_PARTY_AGY_BADGE)
        );

        // When wire `session/set_config_option` fails, wire `current_value` stays on `claude-*`
        // (never masked by local policy normalization) and `clear_selected_model` is set.
        let failed_override = AgyDriver.post_create_session(
            "agy-sess-err",
            &claude_default,
            "",
            &mut |_, _, _| Err("harness_refused".into()),
        );
        assert!(failed_override.clear_selected_model);
        let failed_opt = failed_override
            .config_options
            .iter()
            .find(|opt| opt.id == "model")
            .unwrap();
        assert_eq!(failed_opt.current_value.as_deref(), Some("claude-opus-5-5"));

        // When ONLY `claude-*` models are advertised (even with `currentValue` and
        // `models.currentModelId` omitted), zero `session/set_config_option` calls may
        // default to them and `clear_selected_model` signals no safe default.
        let claude_only = json!({
            "sessionId": "agy-sess-claude-only",
            "configOptions": [{
                "id": "model",
                "name": "Model",
                "category": "model",
                "type": "select",
                "options": [
                    { "value": "claude-sonnet-5-5", "name": "Claude Sonnet 5.5" },
                    { "value": "claude-opus-5-5", "name": "Claude Opus 5.5" }
                ]
            }]
        });
        let mut only_calls = 0usize;
        let only_outcome = AgyDriver.post_create_session(
            "agy-sess-claude-only",
            &claude_only,
            "",
            &mut |_, _, _| {
                only_calls += 1;
                Ok(json!({}))
            },
        );
        assert_eq!(only_calls, 0);
        assert!(only_outcome.clear_selected_model);
    }

    #[test]
    fn agy_choose_auth_respects_cli_login_vs_api_key_modes() {
        let methods = vec![
            "oauth-personal".into(),
            "oauth-business".into(),
            "gemini-api-key".into(),
            "agent-platform".into(),
        ];

        // Default `cli_login` (`OQ-5` default, owner skipped) selects `oauth-personal`.
        assert_eq!(
            AgyDriver.choose_auth_with_mode(&methods, false, AuthMode::CliLogin),
            AuthChoice::Use("oauth-personal")
        );
        assert_eq!(
            AgyDriver.choose_auth_with_mode(&methods, true, AuthMode::CliLogin),
            AuthChoice::Use("oauth-personal")
        );
        // If only `gemini-api-key` is advertised in `cli_login`, use it only when a key exists.
        assert_eq!(
            AgyDriver.choose_auth_with_mode(&["gemini-api-key".into()], true, AuthMode::CliLogin),
            AuthChoice::Use("gemini-api-key")
        );
        assert_eq!(
            AgyDriver.choose_auth_with_mode(&["gemini-api-key".into()], false, AuthMode::CliLogin),
            AuthChoice::Required
        );

        // Explicit `api_key` mode with non-empty key prefers `gemini-api-key` before `oauth-*`.
        assert_eq!(
            AgyDriver.choose_auth_with_mode(&methods, true, AuthMode::ApiKey),
            AuthChoice::Use("gemini-api-key")
        );
        // Without a key (e.g. `GEMINI_API_KEY=""`), `api_key` falls back rather than choosing `gemini-api-key`.
        assert_eq!(
            AgyDriver.choose_auth_with_mode(&methods, false, AuthMode::ApiKey),
            AuthChoice::Use("oauth-personal")
        );

        assert_eq!(
            AgyDriver.choose_auth_with_mode(&[], false, AuthMode::CliLogin),
            AuthChoice::Skip
        );
    }

    #[test]
    fn agy_normalize_config_options_supports_badge_and_hide_toggle() {
        let created = agy_fixture_session_result();
        let raw = parse_session_config_options(&created);

        let shown = AgyDriver.normalize_config_options(&raw, &HarnessPolicy::default());
        let shown_model = shown.iter().find(|o| o.id == "model").unwrap();
        assert!(shown_model
            .options
            .iter()
            .any(|c| c.id == "claude-opus-5-5"
                && c.description.as_deref() == Some(THIRD_PARTY_AGY_BADGE)));

        let hidden = AgyDriver.normalize_config_options(
            &raw,
            &HarnessPolicy {
                hide_third_party_agy_models: true,
                ..HarnessPolicy::default()
            },
        );
        let hidden_model = hidden.iter().find(|o| o.id == "model").unwrap();
        assert!(hidden_model
            .options
            .iter()
            .all(|c| !is_third_party_agy_model_id(&c.id)));
        assert_eq!(hidden_model.current_value.as_deref(), Some("gemini-4-neon"));
    }

    #[test]
    fn agy_check_signed_in_with_env_is_passive() {
        let dir = tempfile::tempdir().expect("tempdir");
        let missing = dir.path().join("missing-agy");
        assert_eq!(
            AgyDriver.check_signed_in_with_env(&missing, Some("dummy-key-value")),
            None,
            "missing binary must return None even when env key is set"
        );

        let fake_bin = dir.path().join("agy");
        std::fs::write(&fake_bin, b"").expect("write fake binary");
        assert_eq!(AgyDriver.check_signed_in_with_env(&fake_bin, None), None);
        assert_eq!(
            AgyDriver.check_signed_in_with_env(&fake_bin, Some("   \t\n  ")),
            None
        );
        assert_eq!(
            AgyDriver.check_signed_in_with_env(&fake_bin, Some("  dummy-key-value  ")),
            Some(true)
        );
    }
}
