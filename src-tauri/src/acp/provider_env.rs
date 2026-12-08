//! Per-child environment isolation, credential source resolution (`env` -> `keychain`),
//! and Tauri -> Node one-shot K2 worker spawn specification (`provider_env.rs`).
//!
//! Enforces Decision 2 (non-empty trimmed env wins over OS keychain), Dissent
//! Mitigation 1 (empty/whitespace env never shadows; closed `activeSource` enum),
//! Decision 3 (headless Linux without Secret Service fails closed with zero
//! keyfile fallback), and Item 11b (zero `login` / `--login` / `--always-approve`
//! tokens in child spawn arguments).

use crate::acp::integrations::claude::{
    resolve_claude_executable, CLAUDE_AGENT_ACP_PROTOCOL_ENV, CLAUDE_AGENT_ACP_PROTOCOL_V1,
    CLAUDE_CODE_EXECUTABLE_ENV,
};
use crate::acp::integrations::driver_named;
use crate::acp::thread_index::sha256_hex;
use crate::acp::ConfigOptionDto;
use crate::keychain::{KeychainBackend, KeychainError, SecretString, KEYRING_UNAVAILABLE_REASON};
use crate::settings_store::{
    is_valid_project_id, validate_launch_args, AuthMode, K2AdapterKind, ProviderSettings,
    SecretSetting,
};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::path::{Path, PathBuf};
use std::process::Command;

pub const K2_ADAPTER_ENV: &str = "NOUS_K2_ADAPTER";
pub const K2_JEV_ENDPOINT_ENV: &str = "NOUS_K2_JEV_ENDPOINT";
pub const K2_MODEL_ENV: &str = "NOUS_K2_MODEL";
pub const K2_JEV_TOKEN_ENV: &str = "NOUS_K2_JEV_TOKEN";
pub const K2_ACTIVE_SOURCE_ENV: &str = "NOUS_K2_ACTIVE_SOURCE";
pub const K2_DISPATCH_ONCE_SCRIPT: &str = "architecture/src/scripts/k2-dispatch-once.ts";
pub const THIRD_PARTY_AGY_BADGE: &str = "third-party via agy";
pub const AGY_AUTH_MODE_ENV: &str = "NOUS_AGY_AUTH_MODE";
/// Antigravity troubleshooting docs specify `"true"` (`"1"` keeps self-updating).
pub const AGY_CLI_DISABLE_AUTO_UPDATE_ENV: &str = "AGY_CLI_DISABLE_AUTO_UPDATE";
pub const AGY_CLI_DISABLE_AUTO_UPDATE_VALUE: &str = "true";

const CLAUDE_OAUTH_TOKEN_ENV: &str = "CLAUDE_CODE_OAUTH_TOKEN";
const HARNESS_API_KEY_ENVS: &[&str] = &[
    "XAI_API_KEY",
    "CURSOR_API_KEY",
    "GEMINI_API_KEY",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    CLAUDE_OAUTH_TOKEN_ENV,
];
const ALL_SECRET_ENVS: &[&str] = &[
    "XAI_API_KEY",
    "CURSOR_API_KEY",
    "GEMINI_API_KEY",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    CLAUDE_OAUTH_TOKEN_ENV,
    K2_JEV_TOKEN_ENV,
    K2_ACTIVE_SOURCE_ENV,
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActiveSource {
    Env,
    Keychain,
    CliLogin,
    #[default]
    None,
}

impl ActiveSource {
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Env => "env",
            Self::Keychain => "keychain",
            Self::CliLogin => "cli_login",
            Self::None => "none",
        }
    }
}

/// Effective harness option policy supplied to `HarnessDriver::normalize_config_options` (`H6`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HarnessPolicy {
    pub auth_mode: AuthMode,
    pub hide_third_party_agy_models: bool,
    pub use_os_keychain: bool,
}

impl Default for HarnessPolicy {
    fn default() -> Self {
        Self {
            auth_mode: AuthMode::CliLogin,
            hide_third_party_agy_models: false,
            use_os_keychain: true,
        }
    }
}

impl HarnessPolicy {
    /// Strict fail-closed policy returned when host runtime state is poisoned:
    /// hides third-party `agy` models and disables OS keychain access.
    pub fn fail_closed() -> Self {
        Self {
            auth_mode: AuthMode::default(),
            hide_third_party_agy_models: true,
            use_os_keychain: false,
        }
    }
}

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

/// Canonical environment variable name for a declared provider (`grok-build`,
/// `cursor-agent`, `agy`, `claude-code`, `jev`). Uses `HarnessDriver::api_key_env()`
/// first so harness modules remain authoritative once wired.
pub fn default_api_key_env(provider_id: &str) -> Option<&'static str> {
    if let Ok(driver) = driver_named(provider_id)
        && let Some(env_name) = driver.api_key_env() {
            return Some(env_name);
        }
    match provider_id {
        "grok-build" => Some("XAI_API_KEY"),
        "cursor-agent" => Some("CURSOR_API_KEY"),
        "agy" => Some("GEMINI_API_KEY"),
        "claude-code" => Some("ANTHROPIC_API_KEY"),
        "jev" => Some(K2_JEV_TOKEN_ENV),
        _ => None,
    }
}

pub fn non_empty_trimmed_env<F>(key: &str, mut lookup: F) -> Option<String>
where
    F: FnMut(&str) -> Option<String>,
{
    let raw = lookup(key)?;
    if raw.contains('\0') {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Resolved provider credential with custom redacted `Debug`.
#[derive(Clone, PartialEq, Eq)]
pub struct EffectiveCredential {
    pub provider: String,
    secret: Option<SecretString>,
    pub active_source: ActiveSource,
    pub env_shadowing_keychain: bool,
    pub overriding_env_var: Option<String>,
    pub keychain_configured: bool,
    pub keyring_available: bool,
    pub keyring_reason: Option<&'static str>,
}

impl EffectiveCredential {
    pub fn has_secret(&self) -> bool {
        self.secret.is_some()
    }

    pub(crate) fn secret(&self) -> Option<&SecretString> {
        self.secret.as_ref()
    }
}

impl fmt::Debug for EffectiveCredential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("EffectiveCredential")
            .field("provider", &self.provider)
            .field("secret", &"<redacted>")
            .field("active_source", &self.active_source)
            .field("env_shadowing_keychain", &self.env_shadowing_keychain)
            .field("overriding_env_var", &self.overriding_env_var)
            .field("keychain_configured", &self.keychain_configured)
            .field("keyring_available", &self.keyring_available)
            .field("keyring_reason", &self.keyring_reason)
            .finish()
    }
}

/// Resolve effective credential according to Decision 2 + Dissent Mitigation 1:
/// 1. Non-empty trimmed canonical process env var (`XAI_API_KEY`, `CURSOR_API_KEY`,
///    `GEMINI_API_KEY`, `NOUS_K2_JEV_TOKEN`) wins first; empty/whitespace is ignored.
/// 2. If `SecretSetting::EnvRef { env_var_name }` names a custom env var, check
///    its non-empty trimmed value next.
/// 3. Otherwise, when `use_os_keychain == true`, query `keychain.rs`.
/// 4. Record `env_shadowing_keychain = non_empty_env_present && keychain_configured`
///    and `active_source: env | keychain | cli_login | none`.
pub fn resolve_provider_credential<F>(
    provider_id: &str,
    settings: &ProviderSettings,
    use_os_keychain: bool,
    cli_signed_in: Option<bool>,
    keychain: &dyn KeychainBackend,
    mut env_lookup: F,
) -> EffectiveCredential
where
    F: FnMut(&str) -> Option<String>,
{
    let kc_status = keychain.probe_availability();
    let mut keyring_available = kc_status.is_available();
    let mut keyring_reason = kc_status.reason();

    let keychain_secret = if use_os_keychain && keyring_available {
        match keychain.get(provider_id) {
            Ok(secret) => secret,
            Err(KeychainError::Unavailable { reason }) => {
                keyring_available = false;
                keyring_reason = Some(reason);
                None
            }
            Err(_) => None,
        }
    } else {
        None
    };

    let setting_marks_keychain = matches!(
        settings.api_key,
        SecretSetting::LiteralRef { configured: true }
    );
    let keychain_configured = if use_os_keychain && keyring_available {
        keychain_secret.is_some()
    } else {
        keychain_secret.is_some() || setting_marks_keychain
    };

    // US-25 Owner Decision #5: In Claude's default (login) mode (`claudeApiKeyOnly == false`),
    // Nous ALWAYS scrubs inherited `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` and NEVER injects
    // any API key, even if a Nous secret exists in env or OS keychain. Only CLI login is active,
    // while `keychain_configured` stays truthful for Settings UI display/clear controls.
    if provider_id == "claude-code" && !settings.claude_api_key_only {
        return EffectiveCredential {
            provider: provider_id.to_string(),
            secret: None,
            active_source: if cli_signed_in == Some(true) {
                ActiveSource::CliLogin
            } else {
                ActiveSource::None
            },
            env_shadowing_keychain: false,
            overriding_env_var: None,
            keychain_configured,
            keyring_available,
            keyring_reason,
        };
    }

    // 1. Canonical provider env var (non-empty trimmed only).
    let mut env_secret: Option<(String, SecretString)> = None;
    if let Some(canonical_var) = default_api_key_env(provider_id)
        && let Some(val) = non_empty_trimmed_env(canonical_var, &mut env_lookup)
            && let Some(sec) = SecretString::new(val) {
                env_secret = Some((canonical_var.to_string(), sec));
            }

    // 2. Explicit `EnvRef` custom variable when canonical env var was absent/blank.
    if env_secret.is_none()
        && let SecretSetting::EnvRef { ref env_var_name } = settings.api_key {
            let custom = env_var_name.trim();
            if !custom.is_empty()
                && let Some(val) = non_empty_trimmed_env(custom, &mut env_lookup)
                    && let Some(sec) = SecretString::new(val) {
                        env_secret = Some((custom.to_string(), sec));
                    }
        }

    if let Some((winning_var, secret)) = env_secret {
        return EffectiveCredential {
            provider: provider_id.to_string(),
            secret: Some(secret),
            active_source: ActiveSource::Env,
            env_shadowing_keychain: keychain_configured,
            overriding_env_var: if keychain_configured {
                Some(winning_var)
            } else {
                None
            },
            keychain_configured,
            keyring_available,
            keyring_reason,
        };
    }

    let effective_auth_mode = if provider_id == "agy" {
        resolve_agy_auth_mode(settings.auth_mode, &mut env_lookup)
    } else {
        settings.auth_mode
    };

    // 3. OS keychain secret (when `useOsKeychain == true` and `LiteralRef` mode).
    let allows_keychain_mode = matches!(settings.api_key, SecretSetting::LiteralRef { .. });
    if use_os_keychain && allows_keychain_mode
        && let Some(secret) = keychain_secret {
            let prefer_cli_login = provider_id != "jev"
                && !(provider_id == "claude-code" && settings.claude_api_key_only)
                && effective_auth_mode == AuthMode::CliLogin
                && cli_signed_in == Some(true);
            if !prefer_cli_login {
                return EffectiveCredential {
                    provider: provider_id.to_string(),
                    secret: Some(secret),
                    active_source: ActiveSource::Keychain,
                    env_shadowing_keychain: false,
                    overriding_env_var: None,
                    keychain_configured: true,
                    keyring_available,
                    keyring_reason,
                };
            }
        }

    // 4. Native CLI login (desk harnesses only; excluded for `claude-code` when
    //    `claudeApiKeyOnly` is enabled because `--hide-claude-auth` blocks CLI logins).
    if provider_id != "jev"
        && !(provider_id == "claude-code" && settings.claude_api_key_only)
        && cli_signed_in == Some(true)
    {
        return EffectiveCredential {
            provider: provider_id.to_string(),
            secret: None,
            active_source: ActiveSource::CliLogin,
            env_shadowing_keychain: false,
            overriding_env_var: None,
            keychain_configured,
            keyring_available,
            keyring_reason,
        };
    }

    EffectiveCredential {
        provider: provider_id.to_string(),
        secret: None,
        active_source: ActiveSource::None,
        env_shadowing_keychain: false,
        overriding_env_var: None,
        keychain_configured,
        keyring_available,
        keyring_reason,
    }
}

/// Isolated per-child `Command` specification with redacted `Debug`.
#[derive(Clone, PartialEq, Eq)]
pub struct ChildSpawnSpec {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env_remove: Vec<String>,
    env_set: Vec<(String, SecretString)>,
}

impl ChildSpawnSpec {
    pub fn apply_to_command(&self, cmd: &mut Command) {
        cmd.args(&self.args).current_dir(&self.cwd);
        for key in &self.env_remove {
            cmd.env_remove(key);
        }
        for (key, val) in &self.env_set {
            cmd.env(key, val.expose_secret());
        }
    }

    pub fn injected_env_keys(&self) -> Vec<&str> {
        self.env_set.iter().map(|(k, _)| k.as_str()).collect()
    }

    /// Deterministic SHA-256 hex fingerprint of this spawn spec (`program`, `args`,
    /// `cwd`, `env_remove`, and `env_set` keys + values) used to detect when an
    /// already-ready child process must be respawned after provider settings or
    /// secret changes. Never exposes or retains raw secret values.
    pub fn spawn_fingerprint(&self) -> String {
        fn feed(buf: &mut Vec<u8>, bytes: &[u8]) {
            buf.extend_from_slice(&(bytes.len() as u64).to_le_bytes());
            buf.extend_from_slice(bytes);
        }
        let mut buf = Vec::with_capacity(256);
        feed(&mut buf, b"v1:program");
        feed(&mut buf, self.program.to_string_lossy().as_bytes());
        feed(&mut buf, b"v1:args");
        buf.extend_from_slice(&(self.args.len() as u64).to_le_bytes());
        for arg in &self.args {
            feed(&mut buf, arg.as_bytes());
        }
        feed(&mut buf, b"v1:cwd");
        feed(&mut buf, self.cwd.to_string_lossy().as_bytes());
        feed(&mut buf, b"v1:env_remove");
        buf.extend_from_slice(&(self.env_remove.len() as u64).to_le_bytes());
        for key in &self.env_remove {
            feed(&mut buf, key.as_bytes());
        }
        feed(&mut buf, b"v1:env_set");
        buf.extend_from_slice(&(self.env_set.len() as u64).to_le_bytes());
        for (key, val) in &self.env_set {
            feed(&mut buf, key.as_bytes());
            feed(&mut buf, val.expose_secret().as_bytes());
        }
        let digest = sha256_hex(&buf);
        buf.fill(0);
        digest
    }

    /// Read non-secret operational env vars (`CLAUDE_CODE_EXECUTABLE`,
    /// `CLAUDE_AGENT_ACP_PROTOCOL`, `AGY_CLI_DISABLE_AUTO_UPDATE`) without ever
    /// exposing credential values.
    pub fn non_secret_env_value(&self, key: &str) -> Option<&str> {
        if !matches!(
            key,
            CLAUDE_CODE_EXECUTABLE_ENV
                | CLAUDE_AGENT_ACP_PROTOCOL_ENV
                | AGY_CLI_DISABLE_AUTO_UPDATE_ENV
        ) {
            return None;
        }
        self.env_set
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.expose_secret())
    }

    #[cfg(test)]
    pub(crate) fn env_value_for_test(&self, key: &str) -> Option<&str> {
        self.env_set
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.expose_secret())
    }
}

impl fmt::Debug for ChildSpawnSpec {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let redacted_keys: Vec<(&str, &'static str)> = self
            .env_set
            .iter()
            .map(|(k, _)| (k.as_str(), "<redacted>"))
            .collect();
        f.debug_struct("ChildSpawnSpec")
            .field("program", &self.program)
            .field("args", &self.args)
            .field("cwd", &self.cwd)
            .field("env_remove", &self.env_remove)
            .field("env_set", &redacted_keys)
            .finish()
    }
}

fn assert_no_forbidden_spawn_tokens(args: &[String]) -> Result<(), String> {
    for arg in args {
        let lower = arg.trim().to_ascii_lowercase();
        if lower == "login"
            || lower == "--login"
            || lower == "-login"
            || lower.starts_with("--login=")
            || lower == "--always-approve"
            || lower.starts_with("--always-approve=")
        {
            return Err("invalid_launch_args".to_string());
        }
    }
    Ok(())
}

/// Build an isolated child `Command` spawn specification for an interactive ACP
/// harness (`grok-build`, `cursor-agent`, `agy`, `claude-code`), stripping all
/// unrelated provider keys and blank env vars while enforcing per-harness
/// credential rules.
#[allow(clippy::too_many_arguments)]
pub fn build_harness_spawn_spec<F>(
    harness_kind: &str,
    default_binary: &Path,
    cwd: &Path,
    settings: &ProviderSettings,
    use_os_keychain: bool,
    cli_signed_in: Option<bool>,
    keychain: &dyn KeychainBackend,
    mut env_lookup: F,
) -> Result<(ChildSpawnSpec, EffectiveCredential), String>
where
    F: FnMut(&str) -> Option<String>,
{
    let driver = driver_named(harness_kind).map_err(str::to_string)?;
    if !settings.enabled {
        return Err("harness_disabled".to_string());
    }
    let extra_args =
        validate_launch_args(&settings.launch_args).map_err(|e| e.reason_code().to_string())?;
    let mut args: Vec<String> = driver.spawn_args_for_settings(settings);
    args.extend(extra_args);
    assert_no_forbidden_spawn_tokens(&args)?;

    let program = if settings.binary_path.trim().is_empty() {
        default_binary.to_path_buf()
    } else {
        PathBuf::from(settings.binary_path.trim())
    };

    let effective_auth_mode = if harness_kind == "agy" {
        resolve_agy_auth_mode(settings.auth_mode, &mut env_lookup)
    } else {
        settings.auth_mode
    };

    let effective = resolve_provider_credential(
        harness_kind,
        settings,
        use_os_keychain,
        cli_signed_in,
        keychain,
        &mut env_lookup,
    );

    // Headless Linux without Secret Service fails closed (`keyring_unavailable`) when
    // `agy` is explicitly in `api_key` mode or `claude-code` is in `claudeApiKeyOnly`
    // mode with OS keychain custody configured and no non-empty env override is present.
    let requires_keychain_secret = (harness_kind == "agy"
        && effective_auth_mode == AuthMode::ApiKey)
        || (harness_kind == "claude-code" && settings.claude_api_key_only);
    if requires_keychain_secret
        && !effective.keyring_available
        && !effective.has_secret()
        && use_os_keychain
        && matches!(
            settings.api_key,
            SecretSetting::LiteralRef { configured: true }
        )
    {
        return Err(KEYRING_UNAVAILABLE_REASON.to_string());
    }

    // US-25 Owner Decision #5:
    // - Always remove inherited `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, plus
    //   all cross-harness secrets in `ALL_SECRET_ENVS`.
    // - For `claude-code` in default (login) mode (`!settings.claude_api_key_only`),
    //   `CLAUDE_CODE_OAUTH_TOKEN` is the user's own Claude login and passes through;
    //   in API-key-only mode (`settings.claude_api_key_only == true`), it is removed.
    // - Bedrock/Vertex and config vars (`CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_USE_BEDROCK`,
    //   `CLAUDE_CODE_USE_VERTEX`, `AWS_*`, `ANTHROPIC_VERTEX_*`, `CLOUD_ML_REGION`)
    //   are never placed in `env_remove` and pass through untouched.
    let env_remove: Vec<String> = ALL_SECRET_ENVS
        .iter()
        .filter(|&&key| {
            !(harness_kind == "claude-code"
                && !settings.claude_api_key_only
                && key == CLAUDE_OAUTH_TOKEN_ENV)
        })
        .map(|s| (*s).to_string())
        .collect();
    let mut env_set = Vec::new();
    // US-25 Owner Decision #5: Never inject `ANTHROPIC_API_KEY` in default (login)
    // mode, even if a Nous secret exists. Inject it ONLY when `claudeApiKeyOnly` is
    // true AND the key comes from Nous's secret mechanism (`effective.secret()`).
    let allow_secret_inject = harness_kind != "claude-code" || settings.claude_api_key_only;
    if allow_secret_inject
        && let (Some(own_env), Some(secret)) =
            (default_api_key_env(harness_kind), effective.secret())
        {
            env_set.push((own_env.to_string(), secret.clone()));
        }

    if harness_kind == "agy"
        && let Some(val) = SecretString::new(AGY_CLI_DISABLE_AUTO_UPDATE_VALUE)
    {
        env_set.push((AGY_CLI_DISABLE_AUTO_UPDATE_ENV.to_string(), val));
    }

    if harness_kind == "claude-code" {
        let claude_exec =
            resolve_claude_executable(&mut env_lookup).ok_or_else(|| "claude_cli_missing".to_string())?;
        if let Some(val) = SecretString::new(claude_exec.to_string_lossy()) {
            env_set.push((CLAUDE_CODE_EXECUTABLE_ENV.to_string(), val));
        }
        if let Some(proto) = SecretString::new(CLAUDE_AGENT_ACP_PROTOCOL_V1) {
            env_set.push((CLAUDE_AGENT_ACP_PROTOCOL_ENV.to_string(), proto));
        }
    }

    Ok((
        ChildSpawnSpec {
            program,
            args,
            cwd: cwd.to_path_buf(),
            env_remove,
            env_set,
        },
        effective,
    ))
}

/// Build the one-shot Tauri -> Node K2 worker spawn specification (`Item 1`):
/// `node --import tsx architecture/src/scripts/k2-dispatch-once.ts --project <projectSlug> --holder-id <holderId>`
/// with `NOUS_K2_ADAPTER`, `NOUS_K2_JEV_ENDPOINT`, `NOUS_K2_MODEL`, `NOUS_K2_JEV_TOKEN`,
/// and `NOUS_K2_ACTIVE_SOURCE` injected strictly into the child `Command` env while
/// stripping `XAI_API_KEY`, `CURSOR_API_KEY`, and `GEMINI_API_KEY` (zero disk files).
pub fn build_k2_worker_spawn_spec<F>(
    repo_root: &Path,
    project_slug: &str,
    holder_id: &str,
    jev_settings: &ProviderSettings,
    use_os_keychain: bool,
    keychain: &dyn KeychainBackend,
    mut env_lookup: F,
) -> Result<(ChildSpawnSpec, EffectiveCredential), String>
where
    F: FnMut(&str) -> Option<String>,
{
    let slug = project_slug.trim();
    let holder = holder_id.trim();
    if !is_valid_project_id(slug) || !is_valid_project_id(holder) {
        return Err("invalid_args".to_string());
    }
    if !jev_settings.enabled {
        return Err("binding_unconfigured".to_string());
    }

    // Non-empty trimmed env overrides win over settings_store (`Decision 2`).
    let adapter_str = if let Some(env_adapter) =
        non_empty_trimmed_env(K2_ADAPTER_ENV, &mut env_lookup)
    {
        K2AdapterKind::parse_strict(&env_adapter)
            .map_err(|_| "binding_unconfigured".to_string())?
            .as_str()
            .to_string()
    } else {
        jev_settings
            .adapter
            .unwrap_or(K2AdapterKind::Jev)
            .as_str()
            .to_string()
    };

    let endpoint_str = non_empty_trimmed_env(K2_JEV_ENDPOINT_ENV, &mut env_lookup)
        .unwrap_or_else(|| jev_settings.endpoint.trim().to_string());
    let model_str = non_empty_trimmed_env(K2_MODEL_ENV, &mut env_lookup)
        .unwrap_or_else(|| jev_settings.selected_model.trim().to_string());

    let effective = resolve_provider_credential(
        "jev",
        jev_settings,
        use_os_keychain,
        None,
        keychain,
        &mut env_lookup,
    );

    // Headless Linux without Secret Service fails closed (`keyring_unavailable`) when
    // OS keychain custody was configured and no non-empty env override is present.
    if !effective.keyring_available
        && !effective.has_secret()
        && use_os_keychain
        && matches!(
            jev_settings.api_key,
            SecretSetting::LiteralRef { configured: true }
        )
    {
        return Err(KEYRING_UNAVAILABLE_REASON.to_string());
    }

    let mut env_remove: Vec<String> = HARNESS_API_KEY_ENVS
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    for k2_var in [
        K2_ADAPTER_ENV,
        K2_JEV_ENDPOINT_ENV,
        K2_MODEL_ENV,
        K2_JEV_TOKEN_ENV,
        K2_ACTIVE_SOURCE_ENV,
    ] {
        env_remove.push(k2_var.to_string());
    }

    let mut env_set = Vec::new();
    if let Some(val) = SecretString::new(&adapter_str) {
        env_set.push((K2_ADAPTER_ENV.to_string(), val));
    }
    if !endpoint_str.is_empty()
        && let Some(val) = SecretString::new(&endpoint_str) {
            env_set.push((K2_JEV_ENDPOINT_ENV.to_string(), val));
        }
    if !model_str.is_empty()
        && let Some(val) = SecretString::new(&model_str) {
            env_set.push((K2_MODEL_ENV.to_string(), val));
        }
    if let Some(secret) = effective.secret() {
        env_set.push((K2_JEV_TOKEN_ENV.to_string(), secret.clone()));
    }
    if let Some(src) = SecretString::new(effective.active_source.as_str()) {
        env_set.push((K2_ACTIVE_SOURCE_ENV.to_string(), src));
    }

    let args = vec![
        "--import".to_string(),
        "tsx".to_string(),
        K2_DISPATCH_ONCE_SCRIPT.to_string(),
        "--project".to_string(),
        slug.to_string(),
        "--holder-id".to_string(),
        holder.to_string(),
    ];
    assert_no_forbidden_spawn_tokens(&args)?;

    let program = if jev_settings.binary_path.trim().is_empty() {
        PathBuf::from("node")
    } else {
        PathBuf::from(jev_settings.binary_path.trim())
    };

    Ok((
        ChildSpawnSpec {
            program,
            args,
            cwd: repo_root.to_path_buf(),
            env_remove,
            env_set,
        },
        effective,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keychain::InMemoryKeychain;
    use std::collections::HashMap;

    #[test]
    fn non_empty_env_wins_over_keychain_while_empty_or_whitespace_env_never_shadows() {
        let keychain = InMemoryKeychain::new();
        let kc_secret = SecretString::new("kc-jev-secret-111").expect("kc secret");
        keychain.set("jev", &kc_secret).expect("set jev");

        let mut settings = ProviderSettings::default_for("jev");
        settings.api_key = SecretSetting::LiteralRef { configured: true };

        // 1. Non-empty trimmed env wins (`env_shadowing_keychain == true`, `active_source == Env`).
        let env_non_empty = HashMap::from([(K2_JEV_TOKEN_ENV, "  env-jev-secret-222  ")]);
        let eff_env = resolve_provider_credential("jev", &settings, true, None, &keychain, |k| {
            env_non_empty.get(k).map(|v| (*v).to_string())
        });
        assert_eq!(eff_env.active_source, ActiveSource::Env);
        assert!(eff_env.env_shadowing_keychain);
        assert_eq!(
            eff_env.overriding_env_var.as_deref(),
            Some(K2_JEV_TOKEN_ENV)
        );
        assert_eq!(
            eff_env.secret().map(SecretString::expose_secret),
            Some("env-jev-secret-222")
        );

        // 2. Empty `ENV=""` NEVER shadows keychain (`env_shadowing_keychain == false`, `active_source == Keychain`).
        for blank in ["", "   ", "\t\n  "] {
            let env_blank = HashMap::from([(K2_JEV_TOKEN_ENV, blank)]);
            let eff_kc =
                resolve_provider_credential("jev", &settings, true, None, &keychain, |k| {
                    env_blank.get(k).map(|v| (*v).to_string())
                });
            assert_eq!(eff_kc.active_source, ActiveSource::Keychain);
            assert!(!eff_kc.env_shadowing_keychain);
            assert_eq!(eff_kc.overriding_env_var, None);
            assert_eq!(
                eff_kc.secret().map(SecretString::expose_secret),
                Some("kc-jev-secret-111")
            );
        }
    }

    #[test]
    fn isolates_harness_keys_and_builds_k2_worker_spawn_spec_without_disk_files_or_debug_leaks() {
        let dir = tempfile::tempdir().expect("tempdir");
        let keychain = InMemoryKeychain::new();
        let sentinel = "§¤‡¶∆Ω≈µ₿₪";
        keychain
            .set(
                "cursor-agent",
                &SecretString::new("cursor-kc-secret-SENTINEL_97531").unwrap(),
            )
            .unwrap();
        keychain
            .set("jev", &SecretString::new(sentinel).unwrap())
            .unwrap();

        let mut cursor_settings = ProviderSettings::default_for("cursor-agent");
        cursor_settings.auth_mode = AuthMode::ApiKey;
        cursor_settings.api_key = SecretSetting::LiteralRef { configured: true };

        let (harness_spec, harness_cred) = build_harness_spawn_spec(
            "cursor-agent",
            Path::new("/usr/bin/cursor-agent"),
            dir.path(),
            &cursor_settings,
            true,
            Some(false),
            &keychain,
            |_| None,
        )
        .expect("cursor spawn spec");

        assert_eq!(harness_cred.active_source, ActiveSource::Keychain);
        assert_eq!(
            harness_spec.env_value_for_test("CURSOR_API_KEY"),
            Some("cursor-kc-secret-SENTINEL_97531")
        );
        assert!(!format!("{harness_spec:?}").contains("SENTINEL_97531"));
        assert!(!format!("{harness_cred:?}").contains("SENTINEL_97531"));
        assert_eq!(harness_spec.env_value_for_test("XAI_API_KEY"), None);
        assert_eq!(harness_spec.env_value_for_test("GEMINI_API_KEY"), None);
        assert_eq!(harness_spec.env_value_for_test(K2_JEV_TOKEN_ENV), None);
        assert!(harness_spec.env_remove.contains(&"XAI_API_KEY".to_string()));
        assert!(harness_spec
            .env_remove
            .contains(&"GEMINI_API_KEY".to_string()));
        assert!(harness_spec
            .env_remove
            .contains(&K2_JEV_TOKEN_ENV.to_string()));

        // K2 one-shot Node worker spawn spec (`k2-dispatch-once.ts`).
        let mut jev_settings = ProviderSettings::default_for("jev");
        jev_settings.adapter = Some(K2AdapterKind::Jev);
        jev_settings.endpoint = "https://jev.example/classify".into();
        jev_settings.selected_model = "system-one".into();
        jev_settings.api_key = SecretSetting::LiteralRef { configured: true };

        let (k2_spec, k2_cred) = build_k2_worker_spawn_spec(
            dir.path(),
            "nous",
            "nous-k2-once:99",
            &jev_settings,
            true,
            &keychain,
            |k| match k {
                "XAI_API_KEY" => Some("xai-ambient-should-strip".into()),
                "CURSOR_API_KEY" => Some("cur-ambient-should-strip".into()),
                "GEMINI_API_KEY" => Some("gem-ambient-should-strip".into()),
                K2_JEV_TOKEN_ENV => Some("   ".into()),
                _ => None,
            },
        )
        .expect("k2 spawn spec");

        assert_eq!(k2_cred.active_source, ActiveSource::Keychain);
        assert_eq!(k2_spec.program, PathBuf::from("node"));
        assert_eq!(
            k2_spec.args,
            vec![
                "--import",
                "tsx",
                "architecture/src/scripts/k2-dispatch-once.ts",
                "--project",
                "nous",
                "--holder-id",
                "nous-k2-once:99",
            ]
        );
        assert_eq!(k2_spec.env_value_for_test(K2_ADAPTER_ENV), Some("jev"));
        assert_eq!(
            k2_spec.env_value_for_test(K2_JEV_ENDPOINT_ENV),
            Some("https://jev.example/classify")
        );
        assert_eq!(
            k2_spec.env_value_for_test(K2_MODEL_ENV),
            Some("system-one")
        );
        assert_eq!(k2_spec.env_value_for_test(K2_JEV_TOKEN_ENV), Some(sentinel));
        assert_eq!(
            k2_spec.env_value_for_test(K2_ACTIVE_SOURCE_ENV),
            Some("keychain")
        );
        for stripped in HARNESS_API_KEY_ENVS {
            assert!(k2_spec.env_remove.contains(&(*stripped).to_string()));
            assert_eq!(k2_spec.env_value_for_test(stripped), None);
        }

        // Zero sentinel characters in Debug formatting of EffectiveCredential and ChildSpawnSpec.
        let dbg_cred = format!("{k2_cred:?}");
        let dbg_spec = format!("{k2_spec:?}");
        for ch in sentinel.chars() {
            assert!(
                !dbg_cred.contains(ch),
                "EffectiveCredential Debug leaked '{ch}': {dbg_cred}"
            );
            assert!(
                !dbg_spec.contains(ch),
                "ChildSpawnSpec Debug leaked '{ch}': {dbg_spec}"
            );
        }

        // Zero files written to temp dir.
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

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

    #[test]
    fn agy_spawn_spec_sets_disable_auto_update_true_and_other_harnesses_do_not() {
        let dir = tempfile::tempdir().expect("tempdir");
        let keychain = InMemoryKeychain::new();

        for auth_mode in [AuthMode::CliLogin, AuthMode::ApiKey] {
            let mut settings = ProviderSettings::default_for("agy");
            settings.auth_mode = auth_mode;
            let (spec, _) = build_harness_spawn_spec(
                "agy",
                Path::new("/usr/bin/agy"),
                dir.path(),
                &settings,
                true,
                Some(true),
                &keychain,
                |_| None,
            )
            .expect("agy spawn spec");
            assert_eq!(
                spec.non_secret_env_value(AGY_CLI_DISABLE_AUTO_UPDATE_ENV),
                Some("true"),
                "agy must set AGY_CLI_DISABLE_AUTO_UPDATE=true (mode={auth_mode:?})"
            );
            assert_eq!(
                spec.env_value_for_test(AGY_CLI_DISABLE_AUTO_UPDATE_ENV),
                Some("true")
            );
        }

        for other in ["cursor-agent", "grok-build"] {
            let settings = ProviderSettings::default_for(other);
            let (spec, _) = build_harness_spawn_spec(
                other,
                Path::new("/usr/bin/other"),
                dir.path(),
                &settings,
                true,
                Some(true),
                &keychain,
                |_| None,
            )
            .expect("other harness spawn spec");
            assert_eq!(
                spec.env_value_for_test(AGY_CLI_DISABLE_AUTO_UPDATE_ENV),
                None,
                "{other} must not set AGY_CLI_DISABLE_AUTO_UPDATE"
            );
        }
    }
}
