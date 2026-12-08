// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Antigravity (`agy`) `OQ-2` third-party model policy and `OQ-5` `authMode`
//! environment resolution (`policy.rs`).

use crate::acp::provider_env::{non_empty_trimmed_env, HarnessPolicy};
use crate::acp::ConfigOptionDto;
use crate::settings_store::AuthMode;

pub const THIRD_PARTY_AGY_BADGE: &str = "third-party via agy";
pub const AGY_AUTH_MODE_ENV: &str = "NOUS_AGY_AUTH_MODE";

pub fn is_third_party_agy_model_id(model_id: &str) -> bool {
    model_id.trim().to_ascii_lowercase().starts_with("claude-")
}

/// Annotate a third-party (`claude-*`) `agy` model label with `"third-party via agy"`
/// while leaving non-`claude-*` labels untouched (idempotent).
pub fn badge_agy_third_party_label(model_id: &str, label: &str) -> String {
    if !is_third_party_agy_model_id(model_id) {
        return label.to_string();
    }
    let trimmed = label.trim();
    if trimmed.contains(THIRD_PARTY_AGY_BADGE) {
        trimmed.to_string()
    } else if trimmed.is_empty() {
        THIRD_PARTY_AGY_BADGE.to_string()
    } else {
        format!("{trimmed} ({THIRD_PARTY_AGY_BADGE})")
    }
}

/// Parse non-empty trimmed `NOUS_AGY_AUTH_MODE` env override (`OQ-5` + Dissent Mitigation 1).
/// Empty, whitespace-only, or unrecognized values return `None` and never shadow settings.
pub fn agy_auth_mode_from_env<F>(env_lookup: F) -> Option<AuthMode>
where
    F: FnMut(&str) -> Option<String>,
{
    let raw = non_empty_trimmed_env(AGY_AUTH_MODE_ENV, env_lookup)?;
    AuthMode::parse_trimmed(&raw)
}

/// Resolve effective `agy` auth mode from visible settings plus optional non-empty
/// `NOUS_AGY_AUTH_MODE` override (`OQ-5` default `cli_login`, `default, owner skipped`).
pub fn resolve_agy_auth_mode<F>(settings_mode: AuthMode, env_lookup: F) -> AuthMode
where
    F: FnMut(&str) -> Option<String>,
{
    agy_auth_mode_from_env(env_lookup).unwrap_or(settings_mode)
}

/// Apply `OQ-2` visibility and badge rules to `agy` `configOptions`:
/// - `hide_third_party_agy_models == false` (default): keep `claude-*` choices visible,
///   badged `"third-party via agy"`, while ensuring they are never auto-defaulted.
/// - `hide_third_party_agy_models == true`: filter `claude-*` choices out.
pub fn apply_agy_third_party_model_policy(
    raw: &[ConfigOptionDto],
    policy: &HarnessPolicy,
) -> Vec<ConfigOptionDto> {
    raw.iter()
        .map(|opt| {
            if opt.id != "model" && opt.category != "model" {
                return opt.clone();
            }
            let mut next = opt.clone();
            if policy.hide_third_party_agy_models {
                next.options
                    .retain(|choice| !is_third_party_agy_model_id(&choice.id));
                if next
                    .current_value
                    .as_deref()
                    .is_some_and(is_third_party_agy_model_id)
                {
                    next.current_value = next.options.first().map(|c| c.id.clone());
                }
            } else {
                for choice in &mut next.options {
                    if is_third_party_agy_model_id(&choice.id) {
                        let next_desc = match choice.description.as_deref() {
                            Some(existing) if existing.contains(THIRD_PARTY_AGY_BADGE) => {
                                existing.to_string()
                            }
                            Some(existing) if !existing.trim().is_empty() => {
                                format!("{existing} ({THIRD_PARTY_AGY_BADGE})")
                            }
                            _ => THIRD_PARTY_AGY_BADGE.to_string(),
                        };
                        choice.description = Some(next_desc);
                    }
                }
            }
            next
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use crate::acp::provider_env::{build_harness_spawn_spec, ActiveSource};
    use crate::keychain::{
        InMemoryKeychain, KeychainBackend, SecretString, KEYRING_UNAVAILABLE_REASON,
    };
    use crate::settings_store::{AuthMode, ProviderSettings, SecretSetting};
    use std::path::Path;

    #[test]
    fn agy_spawn_spec_wires_gemini_api_key_auth_mode_env_override_and_headless_fail_closed() {
        let dir = tempfile::tempdir().expect("tempdir");
        let keychain = InMemoryKeychain::new();
        keychain
            .set(
                "agy",
                &SecretString::new("kc-gemini-key-SENTINEL_123").unwrap(),
            )
            .unwrap();

        // 1. Default `cli_login` with `cli_signed_in = Some(true)` and empty/blank env
        // uses `CliLogin` (does not shadow with blank `GEMINI_API_KEY` or blank `NOUS_AGY_AUTH_MODE`).
        let mut settings = ProviderSettings::default_for("agy");
        settings.api_key = SecretSetting::LiteralRef { configured: true };
        let (cli_spec, cli_cred) = build_harness_spawn_spec(
            "agy",
            Path::new("/usr/bin/agy"),
            dir.path(),
            &settings,
            true,
            Some(true),
            &keychain,
            |k| match k {
                "GEMINI_API_KEY" => Some("   ".into()),
                "NOUS_AGY_AUTH_MODE" => Some("\t ".into()),
                _ => None,
            },
        )
        .expect("cli_login spawn spec");
        assert_eq!(cli_spec.args, vec!["acp"]);
        assert_eq!(cli_cred.active_source, ActiveSource::CliLogin);
        assert_eq!(cli_spec.env_value_for_test("GEMINI_API_KEY"), None);
        assert!(cli_spec.env_remove.contains(&"GEMINI_API_KEY".to_string()));
        assert!(cli_spec.env_remove.contains(&"XAI_API_KEY".to_string()));
        assert!(cli_spec.env_remove.contains(&"CURSOR_API_KEY".to_string()));

        // 2. Non-empty `NOUS_AGY_AUTH_MODE=api_key` flips keychain precedence onto `GEMINI_API_KEY`.
        let (kc_spec, kc_cred) = build_harness_spawn_spec(
            "agy",
            Path::new("/usr/bin/agy"),
            dir.path(),
            &settings,
            true,
            Some(true),
            &keychain,
            |k| match k {
                "NOUS_AGY_AUTH_MODE" => Some("api_key".into()),
                _ => None,
            },
        )
        .expect("api_key keychain spawn spec");
        assert_eq!(kc_cred.active_source, ActiveSource::Keychain);
        assert_eq!(
            kc_spec.env_value_for_test("GEMINI_API_KEY"),
            Some("kc-gemini-key-SENTINEL_123")
        );
        assert!(!format!("{kc_spec:?}").contains("SENTINEL_123"));

        // 3. Non-empty trimmed `GEMINI_API_KEY` wins over keychain and records shadowing.
        let (env_spec, env_cred) = build_harness_spawn_spec(
            "agy",
            Path::new("/usr/bin/agy"),
            dir.path(),
            &settings,
            true,
            Some(true),
            &keychain,
            |k| match k {
                "GEMINI_API_KEY" => Some("  env-gemini-override-999  ".into()),
                _ => None,
            },
        )
        .expect("env override spawn spec");
        assert_eq!(env_cred.active_source, ActiveSource::Env);
        assert!(env_cred.env_shadowing_keychain);
        assert_eq!(
            env_cred.overriding_env_var.as_deref(),
            Some("GEMINI_API_KEY")
        );
        assert_eq!(
            env_spec.env_value_for_test("GEMINI_API_KEY"),
            Some("env-gemini-override-999")
        );

        // 4. Headless Linux without Secret Service fails closed (`keyring_unavailable`) when
        // `agy` is in `api_key` mode with keychain configured and no env override.
        let unavailable = InMemoryKeychain::unavailable();
        let mut api_key_settings = ProviderSettings::default_for("agy");
        api_key_settings.auth_mode = AuthMode::ApiKey;
        api_key_settings.api_key = SecretSetting::LiteralRef { configured: true };
        let err = build_harness_spawn_spec(
            "agy",
            Path::new("/usr/bin/agy"),
            dir.path(),
            &api_key_settings,
            true,
            Some(false),
            &unavailable,
            |_| None,
        )
        .expect_err("headless api_key must fail closed");
        assert_eq!(err, KEYRING_UNAVAILABLE_REASON);

        // Still succeeds with non-empty `GEMINI_API_KEY` env override even when keyring is absent.
        let (headless_env_spec, headless_env_cred) = build_harness_spawn_spec(
            "agy",
            Path::new("/usr/bin/agy"),
            dir.path(),
            &api_key_settings,
            true,
            Some(false),
            &unavailable,
            |k| match k {
                "GEMINI_API_KEY" => Some("headless-env-gemini-key".into()),
                _ => None,
            },
        )
        .expect("headless env override succeeds");
        assert_eq!(headless_env_cred.active_source, ActiveSource::Env);
        assert_eq!(
            headless_env_spec.env_value_for_test("GEMINI_API_KEY"),
            Some("headless-env-gemini-key")
        );
    }
}
