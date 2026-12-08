// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Fail-closed secret, launch-arg, provider, and policy validation (`settings_store/validation.rs`).

use super::types::{
    default_providers_map, FallbackSettings, GlobalSettings, K2AdapterKind,
    OwnerSkippedDefaultsMeta, PermissionSettings, ProjectSettingsPatch, ProviderSettings,
    SecretSetting, SettingsError, CROSS_HARNESS_REPLAY_ALWAYS_CONFIRM, DESK_HARNESS_IDS,
    MAX_BINARY_PATH_LEN, MAX_ENDPOINT_LEN, MAX_FALLBACK_HOPS, MAX_LAUNCH_ARGS, MAX_LAUNCH_ARG_LEN,
    MAX_MODEL_ID_LEN, PROVIDER_IDS, SENSITIVE_FILE_POLICY_ASK, SENSITIVE_FILE_TIMEOUT_SECONDS,
    SETTINGS_SCHEMA_VERSION,
};
use crate::acp::workspace_cwd::{validate_workspace_cwd, validate_workspace_cwd_on_load};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub fn is_valid_project_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 160
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'-'))
}

pub fn is_valid_env_var_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.len() >= 2
        && bytes.len() <= 64
        && (bytes[0].is_ascii_uppercase() || bytes[0] == b'_')
        && bytes
            .iter()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || *b == b'_')
}

fn contains_shell_metachar(arg: &str) -> bool {
    arg.chars().any(|ch| {
        ch.is_control()
            || matches!(
                ch,
                ';' | '|' | '&' | '$' | '`' | '>' | '<' | '(' | ')' | '{' | '}' | '\0'
            )
    })
}

fn is_forbidden_launch_token(arg: &str) -> bool {
    let trimmed = arg.trim();
    let lower = trimmed.to_ascii_lowercase();
    lower == "login"
        || lower == "--login"
        || lower == "-login"
        || lower.starts_with("--login=")
        || lower == "--always-approve"
        || lower.starts_with("--always-approve=")
        || lower == "--dangerously-skip-permissions"
}

pub fn validate_launch_args(args: &[String]) -> Result<Vec<String>, SettingsError> {
    if args.len() > MAX_LAUNCH_ARGS {
        return Err(SettingsError::InvalidLaunchArgs("too_many_launch_args"));
    }
    let mut cleaned = Vec::with_capacity(args.len());
    for raw in args {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.len() > MAX_LAUNCH_ARG_LEN {
            return Err(SettingsError::InvalidLaunchArgs("invalid_launch_arg_length"));
        }
        if contains_shell_metachar(trimmed) {
            return Err(SettingsError::InvalidLaunchArgs(
                "launch_arg_shell_metacharacter",
            ));
        }
        if is_forbidden_launch_token(trimmed) {
            return Err(SettingsError::InvalidLaunchArgs(
                "forbidden_launch_arg_token",
            ));
        }
        if looks_like_raw_secret_token(trimmed) {
            return Err(SettingsError::RawSecretRejected(
                "secret_token_in_launch_args",
            ));
        }
        cleaned.push(trimmed.to_string());
    }
    Ok(cleaned)
}

/// Parse a whitespace-delimited CLI string into a validated token list,
/// rejecting quotes/shell metacharacters, `login`/`--login`, and `--always-approve`.
pub fn parse_launch_args_string(raw: &str) -> Result<Vec<String>, SettingsError> {
    if contains_shell_metachar(raw) || raw.contains('"') || raw.contains('\'') || raw.contains('\\')
    {
        return Err(SettingsError::InvalidLaunchArgs(
            "launch_arg_shell_metacharacter",
        ));
    }
    let tokens: Vec<String> = raw
        .split_ascii_whitespace()
        .map(str::to_string)
        .collect();
    validate_launch_args(&tokens)
}

pub(super) fn validate_binary_path(raw: &str) -> Result<String, SettingsError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.len() > MAX_BINARY_PATH_LEN
        || trimmed.starts_with('-')
        || contains_shell_metachar(trimmed)
    {
        return Err(SettingsError::InvalidLaunchArgs("invalid_binary_path"));
    }
    Ok(trimmed.to_string())
}

pub(super) fn validate_k2_endpoint(raw: &str) -> Result<String, SettingsError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.len() > MAX_ENDPOINT_LEN
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control() || c == ',')
    {
        return Err(SettingsError::InvalidEndpoint("endpoint_invalid_shape"));
    }
    let rest = if let Some(r) = trimmed.strip_prefix("https://") {
        r
    } else if let Some(r) = trimmed.strip_prefix("http://") {
        r
    } else {
        return Err(SettingsError::InvalidEndpoint("endpoint_scheme_rejected"));
    };
    let authority = rest.split('/').next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err(SettingsError::InvalidEndpoint("endpoint_authority_rejected"));
    }
    Ok(trimmed.to_string())
}

pub(super) fn validate_selected_model(raw: &str) -> Result<String, SettingsError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.len() > MAX_MODEL_ID_LEN
        || trimmed.starts_with('-')
        || trimmed.contains("--")
        || !trimmed.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(
                    b,
                    b'.' | b'_' | b'-' | b':' | b'/' | b'[' | b']' | b'=' | b',' | b'@'
                )
        })
    {
        return Err(SettingsError::InvalidModel("invalid_selected_model"));
    }
    Ok(trimmed.to_string())
}

pub(super) fn validate_secret_setting(setting: &SecretSetting) -> Result<SecretSetting, SettingsError> {
    match setting {
        SecretSetting::LiteralRef { configured } => Ok(SecretSetting::LiteralRef {
            configured: *configured,
        }),
        SecretSetting::EnvRef { env_var_name } => {
            let trimmed = env_var_name.trim();
            if !is_valid_env_var_name(trimmed) {
                return Err(SettingsError::InvalidEnvVarName("invalid_env_var_name"));
            }
            Ok(SecretSetting::EnvRef {
                env_var_name: trimmed.to_string(),
            })
        }
    }
}

pub fn looks_like_raw_secret_token(text: &str) -> bool {
    let s = text.trim();
    if s.is_empty() {
        return false;
    }
    if s.contains("-----BEGIN ") && s.contains("PRIVATE KEY") {
        return true;
    }
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("bearer ") && s.len() > 14 {
        return true;
    }
    for prefix in ["sk-", "xai-", "aiza", "ghp_", "gho_", "ghu_", "ghs_", "akia"] {
        if lower.starts_with(prefix) && s.len() >= prefix.len() + 8 {
            return true;
        }
    }
    false
}

pub(super) fn scan_json_for_raw_secrets_and_forbidden_fields(
    value: &Value,
    parent_key: Option<&str>,
) -> Result<(), SettingsError> {
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                let k_lower = k.to_ascii_lowercase();
                if k == "crossVendorFallbackConsent" || k == "cross_vendor_fallback_consent" {
                    return Err(SettingsError::ForbiddenField(k.clone()));
                }
                if matches!(
                    k_lower.as_str(),
                    "secret"
                        | "token"
                        | "literalvalue"
                        | "literal_value"
                        | "rawsecret"
                        | "raw_secret"
                        | "password"
                        | "privatekey"
                        | "private_key"
                ) {
                    return Err(SettingsError::RawSecretRejected("secret_field_on_disk"));
                }
                if k == "value" && parent_key == Some("apiKey") {
                    return Err(SettingsError::RawSecretRejected("apikey_value_on_disk"));
                }
                if (k == "apiKey" || k == "api_key") && v.is_string() {
                    return Err(SettingsError::RawSecretRejected("raw_apikey_string_on_disk"));
                }
                scan_json_for_raw_secrets_and_forbidden_fields(v, Some(k.as_str()))?;
            }
            Ok(())
        }
        Value::Array(items) => {
            for item in items {
                scan_json_for_raw_secrets_and_forbidden_fields(item, parent_key)?;
            }
            Ok(())
        }
        Value::String(s) => {
            if looks_like_raw_secret_token(s) {
                return Err(SettingsError::RawSecretRejected("bare_secret_token_on_disk"));
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn validate_fallback_order(order: &[String]) -> Result<Vec<String>, SettingsError> {
    if order.len() > DESK_HARNESS_IDS.len() {
        return Err(SettingsError::InvalidPolicy("fallback_order_too_long"));
    }
    let mut seen = BTreeSet::new();
    let mut out = Vec::with_capacity(order.len());
    for item in order {
        let trimmed = item.trim();
        if !DESK_HARNESS_IDS.contains(&trimmed) {
            return Err(SettingsError::InvalidProvider(trimmed.to_string()));
        }
        if seen.insert(trimmed.to_string()) {
            out.push(trimmed.to_string());
        }
    }
    Ok(out)
}

pub(super) fn validate_and_normalize_provider(
    provider_id: &str,
    mut settings: ProviderSettings,
) -> Result<ProviderSettings, SettingsError> {
    if !PROVIDER_IDS.contains(&provider_id) {
        return Err(SettingsError::InvalidProvider(provider_id.to_string()));
    }
    settings.binary_path = validate_binary_path(&settings.binary_path)?;
    settings.launch_args = validate_launch_args(&settings.launch_args)?;
    settings.api_key = validate_secret_setting(&settings.api_key)?;
    if provider_id != "claude-code" && settings.claude_api_key_only {
        return Err(SettingsError::InvalidPolicy(
            "claude_api_key_only_only_valid_on_claude_code",
        ));
    }
    if provider_id == "jev" {
        if settings.adapter.is_none() {
            settings.adapter = Some(K2AdapterKind::Jev);
        }
        settings.endpoint = validate_k2_endpoint(&settings.endpoint)?;
        settings.selected_model = validate_selected_model(&settings.selected_model)?;
    } else {
        if settings.adapter.is_some() {
            return Err(SettingsError::InvalidPolicy(
                "adapter_field_only_valid_on_jev",
            ));
        }
        if !settings.endpoint.trim().is_empty() {
            return Err(SettingsError::InvalidEndpoint(
                "endpoint_only_valid_on_jev",
            ));
        }
        settings.endpoint.clear();
        settings.selected_model = validate_selected_model(&settings.selected_model)?;
    }
    Ok(settings)
}

fn validate_permissions(mut perms: PermissionSettings) -> Result<PermissionSettings, SettingsError> {
    if perms.sensitive_file_policy.trim() != SENSITIVE_FILE_POLICY_ASK {
        return Err(SettingsError::InvalidPolicy(
            "sensitive_file_policy_must_be_ask",
        ));
    }
    perms.sensitive_file_policy = SENSITIVE_FILE_POLICY_ASK.to_string();
    perms.sensitive_file_timeout_seconds = SENSITIVE_FILE_TIMEOUT_SECONDS;
    Ok(perms)
}

fn validate_fallback(mut fb: FallbackSettings) -> Result<FallbackSettings, SettingsError> {
    if fb.cross_harness_replay_confirmation.trim() != CROSS_HARNESS_REPLAY_ALWAYS_CONFIRM {
        return Err(SettingsError::InvalidPolicy(
            "cross_harness_replay_confirmation_must_be_always_confirm",
        ));
    }
    fb.cross_harness_replay_confirmation = CROSS_HARNESS_REPLAY_ALWAYS_CONFIRM.to_string();
    if fb.max_hops == 0 || fb.max_hops > MAX_FALLBACK_HOPS {
        return Err(SettingsError::InvalidPolicy("max_hops_exceeds_bound"));
    }
    if fb.cooldown_seconds == 0 || fb.cooldown_seconds > 86_400 {
        return Err(SettingsError::InvalidPolicy("cooldown_out_of_range"));
    }
    fb.fallback_order = validate_fallback_order(&fb.fallback_order)?;
    Ok(fb)
}

pub(super) fn normalize_optional_workspace_cwd(
    raw: Option<String>,
    allow_missing: bool,
) -> Result<Option<String>, SettingsError> {
    let Some(value) = raw else {
        return Ok(None);
    };
    if value.trim().is_empty() {
        return Ok(None);
    }
    if allow_missing {
        validate_workspace_cwd_on_load(&value).map_err(SettingsError::InvalidWorkspaceCwd)
    } else {
        validate_workspace_cwd(&value)
            .map(|p| Some(p.to_string_lossy().into_owned()))
            .map_err(SettingsError::InvalidWorkspaceCwd)
    }
}

pub(super) fn validate_project_patch(
    project_id: &str,
    mut patch: ProjectSettingsPatch,
    allow_missing_workspace_cwd: bool,
) -> Result<ProjectSettingsPatch, SettingsError> {
    if !is_valid_project_id(project_id) {
        return Err(SettingsError::InvalidProjectId);
    }
    patch.workspace_cwd =
        normalize_optional_workspace_cwd(patch.workspace_cwd, allow_missing_workspace_cwd)?;
    for (provider_id, p_patch) in &mut patch.providers {
        if !PROVIDER_IDS.contains(&provider_id.as_str()) {
            return Err(SettingsError::InvalidProvider(provider_id.clone()));
        }
        if let Some(ref bin) = p_patch.binary_path {
            p_patch.binary_path = Some(validate_binary_path(bin)?);
        }
        if let Some(ref args) = p_patch.launch_args {
            p_patch.launch_args = Some(validate_launch_args(args)?);
        }
        if let Some(ref key) = p_patch.api_key {
            p_patch.api_key = Some(validate_secret_setting(key)?);
        }
        if p_patch.claude_api_key_only.is_some() && provider_id != "claude-code" {
            return Err(SettingsError::InvalidPolicy(
                "claude_api_key_only_only_valid_on_claude_code",
            ));
        }
        if let Some(ref adapter_raw) = p_patch.adapter {
            if provider_id != "jev" {
                return Err(SettingsError::InvalidPolicy(
                    "adapter_field_only_valid_on_jev",
                ));
            }
            let parsed = K2AdapterKind::parse_strict(adapter_raw)?;
            p_patch.adapter = Some(parsed.as_str().to_string());
        }
        if let Some(ref ep) = p_patch.endpoint {
            if provider_id != "jev" && !ep.trim().is_empty() {
                return Err(SettingsError::InvalidEndpoint(
                    "endpoint_only_valid_on_jev",
                ));
            }
            p_patch.endpoint = Some(validate_k2_endpoint(ep)?);
        }
        if let Some(ref model) = p_patch.selected_model {
            p_patch.selected_model = Some(validate_selected_model(model)?);
        }
    }
    if let Some(ref perms) = patch.permissions
        && let Some(ref sfp) = perms.sensitive_file_policy
            && sfp.trim() != SENSITIVE_FILE_POLICY_ASK {
                return Err(SettingsError::InvalidPolicy(
                    "sensitive_file_policy_must_be_ask",
                ));
            }
    if let Some(ref mut fb) = patch.fallback {
        if let Some(ref confirm) = fb.cross_harness_replay_confirmation
            && confirm.trim() != CROSS_HARNESS_REPLAY_ALWAYS_CONFIRM {
                return Err(SettingsError::InvalidPolicy(
                    "cross_harness_replay_confirmation_must_be_always_confirm",
                ));
            }
        if let Some(hops) = fb.max_hops
            && (hops == 0 || hops > MAX_FALLBACK_HOPS) {
                return Err(SettingsError::InvalidPolicy("max_hops_exceeds_bound"));
            }
        if let Some(cd) = fb.cooldown_seconds
            && (cd == 0 || cd > 86_400) {
                return Err(SettingsError::InvalidPolicy("cooldown_out_of_range"));
            }
        if let Some(ref order) = fb.fallback_order {
            fb.fallback_order = Some(validate_fallback_order(order)?);
        }
    }
    Ok(patch)
}

pub(super) fn validate_global_settings_inner(
    mut settings: GlobalSettings,
    allow_missing_workspace_cwd: bool,
) -> Result<GlobalSettings, SettingsError> {
    settings.schema_version = SETTINGS_SCHEMA_VERSION;
    settings.owner_skipped_defaults = OwnerSkippedDefaultsMeta::default();
    settings.workspace_cwd =
        normalize_optional_workspace_cwd(settings.workspace_cwd, allow_missing_workspace_cwd)?;

    let mut normalized_providers = default_providers_map();
    for (provider_id, prov) in settings.providers {
        let validated = validate_and_normalize_provider(&provider_id, prov)?;
        normalized_providers.insert(provider_id, validated);
    }
    settings.providers = normalized_providers;
    settings.permissions = validate_permissions(settings.permissions)?;
    settings.fallback = validate_fallback(settings.fallback)?;

    let mut normalized_projects = BTreeMap::new();
    for (project_id, patch) in settings.projects {
        let validated = validate_project_patch(&project_id, patch, allow_missing_workspace_cwd)?;
        normalized_projects.insert(project_id, validated);
    }
    settings.projects = normalized_projects;
    Ok(settings)
}

pub fn validate_global_settings(settings: GlobalSettings) -> Result<GlobalSettings, SettingsError> {
    validate_global_settings_inner(settings, false)
}
