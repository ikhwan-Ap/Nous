//! Non-secret T3-style global and project settings persistence (`settings_store.rs`).
//!
//! Literal credentials never enter this store or its JSON representation on disk:
//! `SecretSetting` records only `{ "kind": "keychain", "configured": bool }` or
//! `{ "kind": "env_ref", "envVarName": "<UPPER_IDENT>" }`. Any raw secret string,
//! unknown field (including the removed `crossVendorFallbackConsent`), `"login"`
//! launch argument, `"--always-approve"`, or shell metacharacter is rejected
//! fail-closed.

use crate::acp::permissions::PermissionPolicy;
use crate::acp::workspace_cwd::{
    validate_workspace_cwd, validate_workspace_cwd_on_load, WorkspaceCwdError,
    WORKSPACE_CWD_ENV_VAR,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, symlink_metadata, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub const SETTINGS_SCHEMA_VERSION: u32 = 1;
pub const OQ5_OWNER_SKIPPED_STATUS: &str = "default, owner skipped";
pub const SENSITIVE_FILE_POLICY_ASK: &str = "ask";
pub const SENSITIVE_FILE_TIMEOUT_SECONDS: u64 = 60;
pub const CROSS_HARNESS_REPLAY_ALWAYS_CONFIRM: &str = "always_confirm";
pub const MAX_FALLBACK_HOPS: u8 = 1;
pub const DEFAULT_FALLBACK_COOLDOWN_SECONDS: u64 = 300;
pub const FALLBACK_COOLDOWN_MS: u64 = 300_000;

pub const PROVIDER_IDS: &[&str] = &["grok-build", "cursor-agent", "agy", "claude-code", "jev"];
pub const DESK_HARNESS_IDS: &[&str] = &["grok-build", "cursor-agent", "agy", "claude-code"];
pub const K2_ALLOWED_ADAPTERS: &[&str] = &["jev", "grok-build", "cursor-agent"];
/// Harnesses whose live acceptance is currently held (`OQ-7` / v2.4 `H4` / US-25).
/// Operators may still select them explicitly on the desk, but they are excluded
/// from automatic fallback target selection.
pub const HELD_FALLBACK_HARNESSES: &[&str] = &["grok-build", "claude-code"];

const MAX_SETTINGS_FILE_BYTES: u64 = 256 * 1024;
const MAX_LAUNCH_ARGS: usize = 32;
const MAX_LAUNCH_ARG_LEN: usize = 256;
const MAX_BINARY_PATH_LEN: usize = 512;
const MAX_ENDPOINT_LEN: usize = 512;
const MAX_MODEL_ID_LEN: usize = 120;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SettingsError {
    RawSecretRejected(&'static str),
    ForbiddenField(String),
    InvalidLaunchArgs(&'static str),
    InvalidProvider(String),
    InvalidK2Adapter(String),
    InvalidEndpoint(&'static str),
    InvalidModel(&'static str),
    InvalidEnvVarName(&'static str),
    InvalidPolicy(&'static str),
    InvalidWorkspaceCwd(WorkspaceCwdError),
    InvalidProjectId,
    Io(&'static str),
    MalformedJson,
}

impl SettingsError {
    pub fn reason_code(&self) -> &'static str {
        match self {
            Self::RawSecretRejected(_) => "raw_secret_rejected",
            Self::ForbiddenField(_) => "forbidden_field",
            Self::InvalidLaunchArgs(_) => "invalid_launch_args",
            Self::InvalidProvider(_) => "invalid_provider",
            Self::InvalidK2Adapter(_) => "invalid_k2_adapter",
            Self::InvalidEndpoint(_) => "invalid_endpoint",
            Self::InvalidModel(_) => "invalid_model",
            Self::InvalidEnvVarName(_) => "invalid_env_var_name",
            Self::InvalidPolicy(_) => "invalid_policy",
            Self::InvalidWorkspaceCwd(err) => err.as_str(),
            Self::InvalidProjectId => "invalid_project_id",
            Self::Io(_) => "settings_io_failed",
            Self::MalformedJson => "settings_malformed_json",
        }
    }
}

impl std::fmt::Display for SettingsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.reason_code())
    }
}

impl std::error::Error for SettingsError {}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthMode {
    #[default]
    CliLogin,
    ApiKey,
}

impl AuthMode {
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::CliLogin => "cli_login",
            Self::ApiKey => "api_key",
        }
    }

    pub fn parse_trimmed(raw: &str) -> Option<Self> {
        match raw.trim() {
            "cli_login" => Some(Self::CliLogin),
            "api_key" => Some(Self::ApiKey),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum K2AdapterKind {
    #[default]
    #[serde(rename = "jev")]
    Jev,
    #[serde(rename = "grok-build")]
    GrokBuild,
    #[serde(rename = "cursor-agent")]
    CursorAgent,
}

impl K2AdapterKind {
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Jev => "jev",
            Self::GrokBuild => "grok-build",
            Self::CursorAgent => "cursor-agent",
        }
    }

    pub fn parse_strict(raw: &str) -> Result<Self, SettingsError> {
        match raw.trim() {
            "jev" => Ok(Self::Jev),
            "grok-build" => Ok(Self::GrokBuild),
            "cursor-agent" => Ok(Self::CursorAgent),
            other => Err(SettingsError::InvalidK2Adapter(other.to_string())),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", deny_unknown_fields)]
pub enum SecretSetting {
    #[serde(rename = "keychain", alias = "literal_ref")]
    LiteralRef { configured: bool },
    #[serde(rename = "env_ref", rename_all = "camelCase")]
    EnvRef { env_var_name: String },
}

impl Default for SecretSetting {
    fn default() -> Self {
        Self::LiteralRef { configured: false }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SettingProvenance {
    Project,
    Global,
    Env,
    Default,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProviderSettings {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub binary_path: String,
    #[serde(default)]
    pub launch_args: Vec<String>,
    #[serde(default)]
    pub auth_mode: AuthMode,
    #[serde(default)]
    pub api_key: SecretSetting,
    /// `claude-code` only (US-25): when `true`, spawn `claude-agent-acp` with
    /// `--hide-claude-auth` and allow Nous's configured Claude API key secret
    /// to be injected (blocks claude.ai subscription logins). Default `false`.
    #[serde(default, skip_serializing_if = "is_false")]
    pub claude_api_key_only: bool,
    /// Present for `jev` (`K2 System One`): `'jev' | 'grok-build' | 'cursor-agent'` (never `'agy'`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adapter: Option<K2AdapterKind>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub endpoint: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub selected_model: String,
}

impl ProviderSettings {
    pub fn default_for(provider_id: &str) -> Self {
        Self {
            enabled: true,
            binary_path: String::new(),
            launch_args: Vec::new(),
            auth_mode: AuthMode::CliLogin,
            api_key: SecretSetting::LiteralRef { configured: false },
            claude_api_key_only: false,
            adapter: if provider_id == "jev" {
                Some(K2AdapterKind::Jev)
            } else {
                None
            },
            endpoint: String::new(),
            selected_model: String::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PermissionSettings {
    #[serde(default = "default_true")]
    pub workspace_auto_allow: bool,
    #[serde(default = "default_true")]
    pub ask_pathless_commands: bool,
    #[serde(default)]
    pub ask_all_writes: bool,
    #[serde(default = "default_sensitive_file_policy")]
    pub sensitive_file_policy: String,
    #[serde(default = "default_sensitive_timeout")]
    pub sensitive_file_timeout_seconds: u64,
}

impl Default for PermissionSettings {
    fn default() -> Self {
        Self {
            workspace_auto_allow: true,
            ask_pathless_commands: true,
            ask_all_writes: false,
            sensitive_file_policy: SENSITIVE_FILE_POLICY_ASK.to_string(),
            sensitive_file_timeout_seconds: SENSITIVE_FILE_TIMEOUT_SECONDS,
        }
    }
}

impl PermissionSettings {
    pub fn to_permission_policy(&self) -> PermissionPolicy {
        PermissionPolicy {
            auto_allow_workspace: self.workspace_auto_allow,
            ask_pathless_commands: self.ask_pathless_commands,
            ask_all_writes: self.ask_all_writes,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FallbackSettings {
    /// ACP desk auto-fallback defaults to `true` (`OQ-1`).
    #[serde(default = "default_true")]
    pub auto_fallback_enabled: bool,
    /// Ordered candidate targets. Defaults to `["cursor-agent", "agy"]` (`OQ-7` / v2.4 `H4`).
    #[serde(default = "default_fallback_order")]
    pub fallback_order: Vec<String>,
    #[serde(default = "default_cooldown_seconds")]
    pub cooldown_seconds: u64,
    #[serde(default = "default_max_hops")]
    pub max_hops: u8,
    /// Read-only per-replay confirmation policy (`OQ-4`; `crossVendorFallbackConsent` removed).
    #[serde(default = "default_replay_confirmation")]
    pub cross_harness_replay_confirmation: String,
}

impl Default for FallbackSettings {
    fn default() -> Self {
        Self {
            auto_fallback_enabled: true,
            fallback_order: default_fallback_order(),
            cooldown_seconds: DEFAULT_FALLBACK_COOLDOWN_SECONDS,
            max_hops: MAX_FALLBACK_HOPS,
            cross_harness_replay_confirmation: CROSS_HARNESS_REPLAY_ALWAYS_CONFIRM.to_string(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OwnerSkippedDefaultsMeta {
    pub use_os_keychain: String,
    pub auth_mode: String,
}

impl Default for OwnerSkippedDefaultsMeta {
    fn default() -> Self {
        Self {
            use_os_keychain: OQ5_OWNER_SKIPPED_STATUS.to_string(),
            auth_mode: OQ5_OWNER_SKIPPED_STATUS.to_string(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProviderSettingsPatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub binary_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub launch_args: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_mode: Option<AuthMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key: Option<SecretSetting>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claude_api_key_only: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adapter: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endpoint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected_model: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PermissionSettingsPatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_auto_allow: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ask_pathless_commands: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ask_all_writes: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sensitive_file_policy: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FallbackSettingsPatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_fallback_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_order: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cooldown_seconds: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_hops: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cross_harness_replay_confirmation: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectSettingsPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hide_third_party_agy_models: Option<bool>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub providers: BTreeMap<String, ProviderSettingsPatch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub permissions: Option<PermissionSettingsPatch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback: Option<FallbackSettingsPatch>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GlobalSettings {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    /// Optional validated canonical workspace folder (`cwd`) for the ACP desk.
    /// `NOUS_HARNESS_CWD` environment override always takes precedence when set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_cwd: Option<String>,
    /// Global OS keychain toggle (`true` default, `default, owner skipped` per `OQ-5`).
    #[serde(default = "default_true")]
    pub use_os_keychain: bool,
    /// Keep `claude-*` models on `agy` visible and badged `"third-party via agy"` (`false` default per `OQ-2`).
    #[serde(default)]
    pub hide_third_party_agy_models: bool,
    #[serde(default = "default_providers_map")]
    pub providers: BTreeMap<String, ProviderSettings>,
    #[serde(default)]
    pub permissions: PermissionSettings,
    #[serde(default)]
    pub fallback: FallbackSettings,
    #[serde(default)]
    pub owner_skipped_defaults: OwnerSkippedDefaultsMeta,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub projects: BTreeMap<String, ProjectSettingsPatch>,
}

impl Default for GlobalSettings {
    fn default() -> Self {
        Self {
            schema_version: SETTINGS_SCHEMA_VERSION,
            workspace_cwd: None,
            use_os_keychain: true,
            hide_third_party_agy_models: false,
            providers: default_providers_map(),
            permissions: PermissionSettings::default(),
            fallback: FallbackSettings::default(),
            owner_skipped_defaults: OwnerSkippedDefaultsMeta::default(),
            projects: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsUpdateInput {
    /// When `Some(project_id)`, applies project-scoped override; when `None`, updates global settings.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clear_project_overrides: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub use_os_keychain: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hide_third_party_agy_models: Option<bool>,
    #[serde(default)]
    pub providers: BTreeMap<String, ProviderSettingsPatch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub permissions: Option<PermissionSettingsPatch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback: Option<FallbackSettingsPatch>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_cwd: Option<String>,
    pub use_os_keychain: bool,
    pub hide_third_party_agy_models: bool,
    pub providers: BTreeMap<String, ProviderSettings>,
    pub permissions: PermissionSettings,
    pub fallback: FallbackSettings,
    pub effective_fallback_order: Vec<String>,
    pub provenance: BTreeMap<String, SettingProvenance>,
    pub env_overrides: BTreeMap<String, String>,
    pub owner_skipped_defaults: OwnerSkippedDefaultsMeta,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsViewDto {
    pub global: GlobalSettings,
    pub project_id: Option<String>,
    pub project_override: Option<ProjectSettingsPatch>,
    pub effective: EffectiveSettings,
}

const fn default_true() -> bool {
    true
}

const fn is_false(value: &bool) -> bool {
    !*value
}

const fn default_schema_version() -> u32 {
    SETTINGS_SCHEMA_VERSION
}

fn default_sensitive_file_policy() -> String {
    SENSITIVE_FILE_POLICY_ASK.to_string()
}

const fn default_sensitive_timeout() -> u64 {
    SENSITIVE_FILE_TIMEOUT_SECONDS
}

fn default_fallback_order() -> Vec<String> {
    vec!["cursor-agent".to_string(), "agy".to_string()]
}

const fn default_cooldown_seconds() -> u64 {
    DEFAULT_FALLBACK_COOLDOWN_SECONDS
}

const fn default_max_hops() -> u8 {
    MAX_FALLBACK_HOPS
}

fn default_replay_confirmation() -> String {
    CROSS_HARNESS_REPLAY_ALWAYS_CONFIRM.to_string()
}

fn default_providers_map() -> BTreeMap<String, ProviderSettings> {
    let mut map = BTreeMap::new();
    for id in PROVIDER_IDS {
        map.insert((*id).to_string(), ProviderSettings::default_for(id));
    }
    map
}

pub fn default_app_data_dir() -> PathBuf {
    if let Ok(explicit) = std::env::var("NOUS_APP_DATA_DIR") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA").filter(|s| !s.is_empty()) {
        return PathBuf::from(local).join("nous");
    }
    if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME").filter(|s| !s.is_empty()) {
        return PathBuf::from(xdg).join("nous");
    }
    if let Some(home) =
        std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).filter(|s| !s.is_empty())
    {
        return PathBuf::from(home).join(".config").join("nous");
    }
    std::env::temp_dir().join("nous")
}

pub fn default_settings_path() -> PathBuf {
    default_app_data_dir().join("settings.json")
}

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

fn validate_binary_path(raw: &str) -> Result<String, SettingsError> {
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

fn validate_k2_endpoint(raw: &str) -> Result<String, SettingsError> {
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

fn validate_selected_model(raw: &str) -> Result<String, SettingsError> {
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

fn validate_secret_setting(setting: &SecretSetting) -> Result<SecretSetting, SettingsError> {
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

fn scan_json_for_raw_secrets_and_forbidden_fields(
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

fn validate_and_normalize_provider(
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

fn normalize_optional_workspace_cwd(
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

fn validate_project_patch(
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

fn validate_global_settings_inner(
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

/// Compute the v2.4 `H4` effective fallback order:
/// excludes held harnesses (`grok-build` while `WP-05` is held per `OQ-7`),
/// disabled providers, and any harness whose readiness is NOT `signed_in == Some(true)`.
pub fn compute_effective_fallback_order(
    configured_order: &[String],
    providers: &BTreeMap<String, ProviderSettings>,
    signed_in_by_harness: &BTreeMap<String, Option<bool>>,
) -> Vec<String> {
    let mut out = Vec::new();
    for candidate in configured_order {
        let kind = candidate.trim();
        if !DESK_HARNESS_IDS.contains(&kind) {
            continue;
        }
        if HELD_FALLBACK_HARNESSES.contains(&kind) {
            continue;
        }
        if !providers.get(kind).is_some_and(|p| p.enabled) {
            continue;
        }
        if signed_in_by_harness.get(kind).copied().flatten() != Some(true) {
            continue;
        }
        if !out.iter().any(|existing| existing == kind) {
            out.push(kind.to_string());
        }
    }
    out
}

fn parse_bool_env(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Some(true),
        "0" | "false" | "no" | "off" => Some(false),
        _ => None,
    }
}

fn apply_provider_patch(
    provider_id: &str,
    base: &mut ProviderSettings,
    patch: &ProviderSettingsPatch,
    provenance: &mut BTreeMap<String, SettingProvenance>,
    layer: SettingProvenance,
) -> Result<(), SettingsError> {
    let prefix = format!("providers.{provider_id}");
    if let Some(enabled) = patch.enabled {
        base.enabled = enabled;
        provenance.insert(format!("{prefix}.enabled"), layer);
    }
    if let Some(ref bin) = patch.binary_path {
        base.binary_path = validate_binary_path(bin)?;
        provenance.insert(format!("{prefix}.binaryPath"), layer);
    }
    if let Some(ref args) = patch.launch_args {
        base.launch_args = validate_launch_args(args)?;
        provenance.insert(format!("{prefix}.launchArgs"), layer);
    }
    if let Some(mode) = patch.auth_mode {
        base.auth_mode = mode;
        provenance.insert(format!("{prefix}.authMode"), layer);
    }
    if let Some(ref key) = patch.api_key {
        base.api_key = validate_secret_setting(key)?;
        provenance.insert(format!("{prefix}.apiKey"), layer);
    }
    if let Some(api_only) = patch.claude_api_key_only {
        if provider_id != "claude-code" {
            return Err(SettingsError::InvalidPolicy(
                "claude_api_key_only_only_valid_on_claude_code",
            ));
        }
        base.claude_api_key_only = api_only;
        provenance.insert(format!("{prefix}.claudeApiKeyOnly"), layer);
    }
    if let Some(ref adapter_raw) = patch.adapter {
        if provider_id != "jev" {
            return Err(SettingsError::InvalidPolicy(
                "adapter_field_only_valid_on_jev",
            ));
        }
        base.adapter = Some(K2AdapterKind::parse_strict(adapter_raw)?);
        provenance.insert(format!("{prefix}.adapter"), layer);
    }
    if let Some(ref ep) = patch.endpoint {
        if provider_id != "jev" && !ep.trim().is_empty() {
            return Err(SettingsError::InvalidEndpoint(
                "endpoint_only_valid_on_jev",
            ));
        }
        base.endpoint = validate_k2_endpoint(ep)?;
        provenance.insert(format!("{prefix}.endpoint"), layer);
    }
    if let Some(ref model) = patch.selected_model {
        base.selected_model = validate_selected_model(model)?;
        provenance.insert(format!("{prefix}.selectedModel"), layer);
    }
    Ok(())
}

/// Resolve effective settings across `Default -> Global -> Project -> Non-empty Env`
/// with explicit provenance per key and `H4`-filtered `effectiveFallbackOrder`.
pub fn resolve_effective_settings<F>(
    global: &GlobalSettings,
    project_id: Option<&str>,
    signed_in_by_harness: &BTreeMap<String, Option<bool>>,
    mut env_lookup: F,
) -> EffectiveSettings
where
    F: FnMut(&str) -> Option<String>,
{
    let defaults = GlobalSettings::default();
    let mut provenance = BTreeMap::new();
    let mut env_overrides = BTreeMap::new();

    let mut workspace_cwd = global.workspace_cwd.clone();
    provenance.insert(
        "workspaceCwd".into(),
        if workspace_cwd.is_some() {
            SettingProvenance::Global
        } else {
            SettingProvenance::Default
        },
    );

    let mut use_os_keychain = global.use_os_keychain;
    provenance.insert(
        "useOsKeychain".into(),
        if global.use_os_keychain == defaults.use_os_keychain {
            SettingProvenance::Default
        } else {
            SettingProvenance::Global
        },
    );

    let mut hide_third_party_agy_models = global.hide_third_party_agy_models;
    provenance.insert(
        "hideThirdPartyAgyModels".into(),
        if global.hide_third_party_agy_models == defaults.hide_third_party_agy_models {
            SettingProvenance::Default
        } else {
            SettingProvenance::Global
        },
    );

    let mut providers = global.providers.clone();
    for id in PROVIDER_IDS {
        let def_p = ProviderSettings::default_for(id);
        let cur_p = providers
            .entry((*id).to_string())
            .or_insert_with(|| def_p.clone());
        let pfx = format!("providers.{id}");
        provenance.insert(
            format!("{pfx}.enabled"),
            if cur_p.enabled == def_p.enabled {
                SettingProvenance::Default
            } else {
                SettingProvenance::Global
            },
        );
        provenance.insert(
            format!("{pfx}.authMode"),
            if cur_p.auth_mode == def_p.auth_mode {
                SettingProvenance::Default
            } else {
                SettingProvenance::Global
            },
        );
        provenance.insert(
            format!("{pfx}.binaryPath"),
            if cur_p.binary_path == def_p.binary_path {
                SettingProvenance::Default
            } else {
                SettingProvenance::Global
            },
        );
        provenance.insert(
            format!("{pfx}.launchArgs"),
            if cur_p.launch_args == def_p.launch_args {
                SettingProvenance::Default
            } else {
                SettingProvenance::Global
            },
        );
        if *id == "claude-code" {
            provenance.insert(
                format!("{pfx}.claudeApiKeyOnly"),
                if cur_p.claude_api_key_only == def_p.claude_api_key_only {
                    SettingProvenance::Default
                } else {
                    SettingProvenance::Global
                },
            );
        }
        if *id == "jev" {
            provenance.insert(
                format!("{pfx}.adapter"),
                if cur_p.adapter == def_p.adapter {
                    SettingProvenance::Default
                } else {
                    SettingProvenance::Global
                },
            );
            provenance.insert(
                format!("{pfx}.endpoint"),
                if cur_p.endpoint == def_p.endpoint {
                    SettingProvenance::Default
                } else {
                    SettingProvenance::Global
                },
            );
            provenance.insert(
                format!("{pfx}.selectedModel"),
                if cur_p.selected_model == def_p.selected_model {
                    SettingProvenance::Default
                } else {
                    SettingProvenance::Global
                },
            );
        }
    }

    let mut permissions = global.permissions.clone();
    provenance.insert(
        "permissions.workspaceAutoAllow".into(),
        if permissions.workspace_auto_allow == defaults.permissions.workspace_auto_allow {
            SettingProvenance::Default
        } else {
            SettingProvenance::Global
        },
    );
    provenance.insert(
        "permissions.askPathlessCommands".into(),
        if permissions.ask_pathless_commands == defaults.permissions.ask_pathless_commands {
            SettingProvenance::Default
        } else {
            SettingProvenance::Global
        },
    );
    provenance.insert(
        "permissions.askAllWrites".into(),
        if permissions.ask_all_writes == defaults.permissions.ask_all_writes {
            SettingProvenance::Default
        } else {
            SettingProvenance::Global
        },
    );
    provenance.insert(
        "permissions.sensitiveFilePolicy".into(),
        SettingProvenance::Default,
    );

    let mut fallback = global.fallback.clone();
    provenance.insert(
        "fallback.autoFallbackEnabled".into(),
        if fallback.auto_fallback_enabled == defaults.fallback.auto_fallback_enabled {
            SettingProvenance::Default
        } else {
            SettingProvenance::Global
        },
    );
    provenance.insert(
        "fallback.fallbackOrder".into(),
        if fallback.fallback_order == defaults.fallback.fallback_order {
            SettingProvenance::Default
        } else {
            SettingProvenance::Global
        },
    );
    provenance.insert(
        "fallback.cooldownSeconds".into(),
        if fallback.cooldown_seconds == defaults.fallback.cooldown_seconds {
            SettingProvenance::Default
        } else {
            SettingProvenance::Global
        },
    );
    provenance.insert(
        "fallback.crossHarnessReplayConfirmation".into(),
        SettingProvenance::Default,
    );

    // Layer 2: Project override (when present).
    if let Some(pid) = project_id
        && let Some(proj) = global.projects.get(pid) {
            if let Some(ref cwd) = proj.workspace_cwd {
                workspace_cwd = Some(cwd.clone());
                provenance.insert("workspaceCwd".into(), SettingProvenance::Project);
            }
            if let Some(hide) = proj.hide_third_party_agy_models {
                hide_third_party_agy_models = hide;
                provenance.insert("hideThirdPartyAgyModels".into(), SettingProvenance::Project);
            }
            for (provider_id, p_patch) in &proj.providers {
                if let Some(target) = providers.get_mut(provider_id) {
                    let _ = apply_provider_patch(
                        provider_id,
                        target,
                        p_patch,
                        &mut provenance,
                        SettingProvenance::Project,
                    );
                }
            }
            if let Some(ref p_perms) = proj.permissions {
                if let Some(v) = p_perms.workspace_auto_allow {
                    permissions.workspace_auto_allow = v;
                    provenance.insert(
                        "permissions.workspaceAutoAllow".into(),
                        SettingProvenance::Project,
                    );
                }
                if let Some(v) = p_perms.ask_pathless_commands {
                    permissions.ask_pathless_commands = v;
                    provenance.insert(
                        "permissions.askPathlessCommands".into(),
                        SettingProvenance::Project,
                    );
                }
                if let Some(v) = p_perms.ask_all_writes {
                    permissions.ask_all_writes = v;
                    provenance.insert(
                        "permissions.askAllWrites".into(),
                        SettingProvenance::Project,
                    );
                }
            }
            if let Some(ref p_fb) = proj.fallback {
                if let Some(v) = p_fb.auto_fallback_enabled {
                    fallback.auto_fallback_enabled = v;
                    provenance.insert(
                        "fallback.autoFallbackEnabled".into(),
                        SettingProvenance::Project,
                    );
                }
                if let Some(ref order) = p_fb.fallback_order {
                    fallback.fallback_order = order.clone();
                    provenance.insert("fallback.fallbackOrder".into(), SettingProvenance::Project);
                }
                if let Some(cd) = p_fb.cooldown_seconds {
                    fallback.cooldown_seconds = cd;
                    provenance.insert(
                        "fallback.cooldownSeconds".into(),
                        SettingProvenance::Project,
                    );
                }
            }
        }

    // Layer 3: Badged non-empty environment overrides (`OQ-5` + Dissent Mitigation 1).
    // Empty or whitespace-only env strings NEVER override or shadow.
    if let Some(raw_disable) = env_lookup("NOUS_KEYCHAIN_DISABLE") {
        let trimmed = raw_disable.trim();
        if !trimmed.is_empty()
            && let Some(disabled) = parse_bool_env(trimmed)
                && disabled {
                    use_os_keychain = false;
                    provenance.insert("useOsKeychain".into(), SettingProvenance::Env);
                    env_overrides.insert("useOsKeychain".into(), "NOUS_KEYCHAIN_DISABLE".into());
                }
    }
    if let Some(raw_agy_mode) = env_lookup("NOUS_AGY_AUTH_MODE") {
        let trimmed = raw_agy_mode.trim();
        if !trimmed.is_empty()
            && let Some(mode) = AuthMode::parse_trimmed(trimmed)
                && let Some(agy_prov) = providers.get_mut("agy") {
                    agy_prov.auth_mode = mode;
                    provenance.insert("providers.agy.authMode".into(), SettingProvenance::Env);
                    env_overrides.insert("providers.agy.authMode".into(), "NOUS_AGY_AUTH_MODE".into());
                }
    }

    if let Some(raw_cwd) = env_lookup(WORKSPACE_CWD_ENV_VAR) {
        let trimmed = raw_cwd.trim();
        if !trimmed.is_empty() {
            if let Ok(canon) = validate_workspace_cwd(trimmed) {
                workspace_cwd = Some(canon.to_string_lossy().into_owned());
                provenance.insert("workspaceCwd".into(), SettingProvenance::Env);
                env_overrides.insert("workspaceCwd".into(), WORKSPACE_CWD_ENV_VAR.into());
            }
        }
    }

    let effective_fallback_order = compute_effective_fallback_order(
        &fallback.fallback_order,
        &providers,
        signed_in_by_harness,
    );

    EffectiveSettings {
        workspace_cwd,
        use_os_keychain,
        hide_third_party_agy_models,
        providers,
        permissions,
        fallback,
        effective_fallback_order,
        provenance,
        env_overrides,
        owner_skipped_defaults: OwnerSkippedDefaultsMeta::default(),
    }
}

#[derive(Clone, Debug)]
pub struct SettingsStore {
    path: PathBuf,
}

impl Default for SettingsStore {
    fn default() -> Self {
        Self::new(default_settings_path())
    }
}

impl SettingsStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn load(&self) -> Result<GlobalSettings, SettingsError> {
        let meta = match symlink_metadata(&self.path) {
            Ok(meta) => meta,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Ok(GlobalSettings::default());
            }
            Err(_) => return Err(SettingsError::Io("stat_failed")),
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(SettingsError::Io("symlink_or_non_file_rejected"));
        }
        if meta.len() > MAX_SETTINGS_FILE_BYTES {
            return Err(SettingsError::Io("settings_file_too_large"));
        }
        let mut bytes = Vec::new();
        let file = File::open(&self.path).map_err(|_| SettingsError::Io("open_failed"))?;
        file.take(MAX_SETTINGS_FILE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| SettingsError::Io("read_failed"))?;
        if bytes.len() as u64 > MAX_SETTINGS_FILE_BYTES {
            return Err(SettingsError::Io("settings_file_too_large"));
        }
        Self::parse_json_bytes(&bytes)
    }

    pub fn parse_json_bytes(bytes: &[u8]) -> Result<GlobalSettings, SettingsError> {
        let raw_val: Value =
            serde_json::from_slice(bytes).map_err(|_| SettingsError::MalformedJson)?;
        scan_json_for_raw_secrets_and_forbidden_fields(&raw_val, None)?;
        let parsed: GlobalSettings =
            serde_json::from_value(raw_val).map_err(|_| SettingsError::MalformedJson)?;
        validate_global_settings_inner(parsed, true)
    }

    pub fn save(&self, settings: &GlobalSettings) -> Result<GlobalSettings, SettingsError> {
        let validated = validate_global_settings(settings.clone())?;
        let serialized_val =
            serde_json::to_value(&validated).map_err(|_| SettingsError::MalformedJson)?;
        scan_json_for_raw_secrets_and_forbidden_fields(&serialized_val, None)?;
        let pretty = serde_json::to_vec_pretty(&serialized_val)
            .map_err(|_| SettingsError::MalformedJson)?;

        if let Ok(meta) = symlink_metadata(&self.path)
            && meta.file_type().is_symlink() {
                return Err(SettingsError::Io("symlink_or_non_file_rejected"));
            }
        let Some(parent) = self.path.parent() else {
            return Err(SettingsError::Io("missing_parent_dir"));
        };
        fs::create_dir_all(parent).map_err(|_| SettingsError::Io("mkdir_failed"))?;

        let tmp_path = parent.join(format!(
            ".settings.json.{}.tmp",
            uuid::Uuid::new_v4().simple()
        ));
        {
            let mut tmp_file =
                File::create(&tmp_path).map_err(|_| SettingsError::Io("create_tmp_failed"))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = tmp_file.set_permissions(fs::Permissions::from_mode(0o600));
            }
            tmp_file
                .write_all(&pretty)
                .and_then(|()| tmp_file.sync_all())
                .map_err(|_| {
                    let _ = fs::remove_file(&tmp_path);
                    SettingsError::Io("write_tmp_failed")
                })?;
        }
        fs::rename(&tmp_path, &self.path).map_err(|_| {
            let _ = fs::remove_file(&tmp_path);
            SettingsError::Io("rename_tmp_failed")
        })?;
        Ok(validated)
    }

    pub fn apply_update(
        &self,
        patch: SettingsUpdateInput,
    ) -> Result<GlobalSettings, SettingsError> {
        let raw_patch_val =
            serde_json::to_value(&patch).map_err(|_| SettingsError::MalformedJson)?;
        scan_json_for_raw_secrets_and_forbidden_fields(&raw_patch_val, None)?;

        let mut current = self.load()?;

        if let Some(ref project_id) = patch.project_id {
            if !is_valid_project_id(project_id) {
                return Err(SettingsError::InvalidProjectId);
            }
            if patch.clear_project_overrides == Some(true) {
                current.projects.remove(project_id);
                return self.save(&current);
            }
            let mut proj = current
                .projects
                .get(project_id)
                .cloned()
                .unwrap_or_default();
            if let Some(raw_cwd) = patch.workspace_cwd {
                proj.workspace_cwd = normalize_optional_workspace_cwd(Some(raw_cwd), false)?;
            }
            if let Some(hide) = patch.hide_third_party_agy_models {
                proj.hide_third_party_agy_models = Some(hide);
            }
            for (provider_id, p_patch) in patch.providers {
                if !PROVIDER_IDS.contains(&provider_id.as_str()) {
                    return Err(SettingsError::InvalidProvider(provider_id));
                }
                let entry = proj.providers.entry(provider_id).or_default();
                if p_patch.enabled.is_some() {
                    entry.enabled = p_patch.enabled;
                }
                if p_patch.binary_path.is_some() {
                    entry.binary_path = p_patch.binary_path;
                }
                if p_patch.launch_args.is_some() {
                    entry.launch_args = p_patch.launch_args;
                }
                if p_patch.auth_mode.is_some() {
                    entry.auth_mode = p_patch.auth_mode;
                }
                if p_patch.api_key.is_some() {
                    entry.api_key = p_patch.api_key;
                }
                if p_patch.claude_api_key_only.is_some() {
                    entry.claude_api_key_only = p_patch.claude_api_key_only;
                }
                if p_patch.adapter.is_some() {
                    entry.adapter = p_patch.adapter;
                }
                if p_patch.endpoint.is_some() {
                    entry.endpoint = p_patch.endpoint;
                }
                if p_patch.selected_model.is_some() {
                    entry.selected_model = p_patch.selected_model;
                }
            }
            if let Some(perms_patch) = patch.permissions {
                let entry = proj.permissions.get_or_insert_with(Default::default);
                if perms_patch.workspace_auto_allow.is_some() {
                    entry.workspace_auto_allow = perms_patch.workspace_auto_allow;
                }
                if perms_patch.ask_pathless_commands.is_some() {
                    entry.ask_pathless_commands = perms_patch.ask_pathless_commands;
                }
                if perms_patch.ask_all_writes.is_some() {
                    entry.ask_all_writes = perms_patch.ask_all_writes;
                }
                if perms_patch.sensitive_file_policy.is_some() {
                    entry.sensitive_file_policy = perms_patch.sensitive_file_policy;
                }
            }
            if let Some(fb_patch) = patch.fallback {
                let entry = proj.fallback.get_or_insert_with(Default::default);
                if fb_patch.auto_fallback_enabled.is_some() {
                    entry.auto_fallback_enabled = fb_patch.auto_fallback_enabled;
                }
                if fb_patch.fallback_order.is_some() {
                    entry.fallback_order = fb_patch.fallback_order;
                }
                if fb_patch.cooldown_seconds.is_some() {
                    entry.cooldown_seconds = fb_patch.cooldown_seconds;
                }
                if fb_patch.max_hops.is_some() {
                    entry.max_hops = fb_patch.max_hops;
                }
                if fb_patch.cross_harness_replay_confirmation.is_some() {
                    entry.cross_harness_replay_confirmation =
                        fb_patch.cross_harness_replay_confirmation;
                }
            }
            let validated_proj = validate_project_patch(project_id, proj, false)?;
            current.projects.insert(project_id.clone(), validated_proj);
            return self.save(&current);
        }

        // Global update.
        if let Some(raw_cwd) = patch.workspace_cwd {
            current.workspace_cwd = normalize_optional_workspace_cwd(Some(raw_cwd), false)?;
        }
        if let Some(use_kc) = patch.use_os_keychain {
            current.use_os_keychain = use_kc;
        }
        if let Some(hide) = patch.hide_third_party_agy_models {
            current.hide_third_party_agy_models = hide;
        }
        let mut dummy_prov = BTreeMap::new();
        for (provider_id, p_patch) in patch.providers {
            if !PROVIDER_IDS.contains(&provider_id.as_str()) {
                return Err(SettingsError::InvalidProvider(provider_id));
            }
            let entry = current
                .providers
                .entry(provider_id.clone())
                .or_insert_with(|| ProviderSettings::default_for(&provider_id));
            apply_provider_patch(
                &provider_id,
                entry,
                &p_patch,
                &mut dummy_prov,
                SettingProvenance::Global,
            )?;
        }
        if let Some(perms_patch) = patch.permissions {
            if let Some(v) = perms_patch.workspace_auto_allow {
                current.permissions.workspace_auto_allow = v;
            }
            if let Some(v) = perms_patch.ask_pathless_commands {
                current.permissions.ask_pathless_commands = v;
            }
            if let Some(v) = perms_patch.ask_all_writes {
                current.permissions.ask_all_writes = v;
            }
            if let Some(sfp) = perms_patch.sensitive_file_policy {
                current.permissions.sensitive_file_policy = sfp;
            }
        }
        if let Some(fb_patch) = patch.fallback {
            if let Some(v) = fb_patch.auto_fallback_enabled {
                current.fallback.auto_fallback_enabled = v;
            }
            if let Some(order) = fb_patch.fallback_order {
                current.fallback.fallback_order = order;
            }
            if let Some(cd) = fb_patch.cooldown_seconds {
                current.fallback.cooldown_seconds = cd;
            }
            if let Some(hops) = fb_patch.max_hops {
                current.fallback.max_hops = hops;
            }
            if let Some(confirm) = fb_patch.cross_harness_replay_confirmation {
                current.fallback.cross_harness_replay_confirmation = confirm;
            }
        }

        self.save(&current)
    }

    pub fn set_keychain_configured(
        &self,
        provider_id: &str,
        configured: bool,
    ) -> Result<GlobalSettings, SettingsError> {
        if !PROVIDER_IDS.contains(&provider_id) {
            return Err(SettingsError::InvalidProvider(provider_id.to_string()));
        }
        let mut current = self.load()?;
        let entry = current
            .providers
            .entry(provider_id.to_string())
            .or_insert_with(|| ProviderSettings::default_for(provider_id));
        entry.api_key = SecretSetting::LiteralRef { configured };
        self.save(&current)
    }

    pub fn set_workspace_cwd(
        &self,
        raw_path: &str,
        project_id: Option<&str>,
        clear_project_override: Option<&str>,
    ) -> Result<GlobalSettings, SettingsError> {
        if let Some(pid) = project_id {
            if !is_valid_project_id(pid) {
                return Err(SettingsError::InvalidProjectId);
            }
        }
        let canonical = validate_workspace_cwd(raw_path)
            .map_err(SettingsError::InvalidWorkspaceCwd)?
            .to_string_lossy()
            .into_owned();
        let mut current = self.load()?;
        if let Some(pid) = project_id {
            let proj = current.projects.entry(pid.to_string()).or_default();
            proj.workspace_cwd = Some(canonical);
        } else {
            current.workspace_cwd = Some(canonical);
            if let Some(clear_pid) = clear_project_override {
                if let Some(proj) = current.projects.get_mut(clear_pid) {
                    proj.workspace_cwd = None;
                }
            }
        }
        self.save(&current)
    }

    pub fn view<F>(
        &self,
        project_id: Option<&str>,
        signed_in_by_harness: &BTreeMap<String, Option<bool>>,
        env_lookup: F,
    ) -> Result<SettingsViewDto, SettingsError>
    where
        F: FnMut(&str) -> Option<String>,
    {
        if let Some(pid) = project_id
            && !is_valid_project_id(pid) {
                return Err(SettingsError::InvalidProjectId);
            }
        let global = self.load()?;
        let project_override = project_id.and_then(|pid| global.projects.get(pid).cloned());
        let effective =
            resolve_effective_settings(&global, project_id, signed_in_by_harness, env_lookup);
        Ok(SettingsViewDto {
            global,
            project_id: project_id.map(str::to_string),
            project_override,
            effective,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn fresh_defaults_match_settled_owner_decisions_oq1_oq2_oq3_oq4_oq5_oq7() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = SettingsStore::new(dir.path().join("settings.json"));
        let loaded = store.load().expect("fresh load");

        // OQ-1: autoFallbackEnabled = true by default
        assert!(loaded.fallback.auto_fallback_enabled);
        assert_eq!(loaded.fallback.max_hops, 1);
        assert_eq!(loaded.fallback.cooldown_seconds, 300);

        // OQ-2: hideThirdPartyAgyModels = false by default
        assert!(!loaded.hide_third_party_agy_models);

        // OQ-3: sensitiveFilePolicy = "ask" with 60s timeout
        assert_eq!(loaded.permissions.sensitive_file_policy, "ask");
        assert_eq!(loaded.permissions.sensitive_file_timeout_seconds, 60);
        assert!(loaded.permissions.workspace_auto_allow);
        assert!(loaded.permissions.ask_pathless_commands);
        assert!(!loaded.permissions.ask_all_writes);

        // OQ-4: crossHarnessReplayConfirmation = "always_confirm", no crossVendorFallbackConsent
        assert_eq!(
            loaded.fallback.cross_harness_replay_confirmation,
            "always_confirm"
        );
        let as_json = serde_json::to_string(&loaded).expect("serialize");
        assert!(!as_json.contains("crossVendorFallbackConsent"));

        // OQ-5: useOsKeychain = true, authMode = cli_login, marked "default, owner skipped"
        assert!(loaded.use_os_keychain);
        assert_eq!(
            loaded.owner_skipped_defaults.use_os_keychain,
            "default, owner skipped"
        );
        assert_eq!(
            loaded.owner_skipped_defaults.auth_mode,
            "default, owner skipped"
        );
        for id in PROVIDER_IDS {
            let prov = loaded.providers.get(*id).expect(id);
            assert_eq!(prov.auth_mode, AuthMode::CliLogin);
        }
        assert_eq!(
            loaded.providers["jev"].adapter,
            Some(K2AdapterKind::Jev)
        );

        // OQ-7 / v2.4 H4: default fallbackOrder = ["cursor-agent", "agy"]
        assert_eq!(
            loaded.fallback.fallback_order,
            vec!["cursor-agent".to_string(), "agy".to_string()]
        );
    }

    #[test]
    fn rejects_raw_secrets_on_disk_and_removed_consent_field() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("settings.json");
        let store = SettingsStore::new(path.clone());

        let raw_string_apikey = json!({
            "providers": {
                "jev": {
                    "enabled": true,
                    "apiKey": "sk-ant-fake-raw-secret-1234567890"
                }
            }
        });
        fs::write(&path, serde_json::to_vec(&raw_string_apikey).unwrap()).unwrap();
        assert!(matches!(
            store.load(),
            Err(SettingsError::RawSecretRejected(_))
        ));

        let object_with_value = json!({
            "providers": {
                "jev": {
                    "enabled": true,
                    "apiKey": { "kind": "keychain", "configured": true, "value": "secret123" }
                }
            }
        });
        fs::write(&path, serde_json::to_vec(&object_with_value).unwrap()).unwrap();
        assert!(matches!(
            store.load(),
            Err(SettingsError::RawSecretRejected(_))
        ));

        let secret_in_env_ref = json!({
            "providers": {
                "grok-build": {
                    "enabled": true,
                    "apiKey": { "kind": "env_ref", "envVarName": "xai-fake-literal-key-99999999" }
                }
            }
        });
        fs::write(&path, serde_json::to_vec(&secret_in_env_ref).unwrap()).unwrap();
        assert!(matches!(
            store.load(),
            Err(SettingsError::RawSecretRejected(_) | SettingsError::InvalidEnvVarName(_))
        ));

        let dropped_consent = json!({
            "fallback": {
                "autoFallbackEnabled": true,
                "crossVendorFallbackConsent": true
            }
        });
        fs::write(&path, serde_json::to_vec(&dropped_consent).unwrap()).unwrap();
        assert!(matches!(
            store.load(),
            Err(SettingsError::ForbiddenField(_))
        ));
    }

    #[test]
    fn rejects_login_always_approve_shell_metachars_and_agy_k2_adapter() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = SettingsStore::new(dir.path().join("settings.json"));

        for bad_arg in [
            "login",
            "--login",
            "-login",
            "--LOGIN",
            "--always-approve",
            "--always-approve=true",
            "--dangerously-skip-permissions",
            "--flag;rm -rf /",
            "$(whoami)",
            "arg|cat",
        ] {
            let mut providers = BTreeMap::new();
            providers.insert(
                "grok-build".into(),
                ProviderSettingsPatch {
                    launch_args: Some(vec![bad_arg.into()]),
                    ..Default::default()
                },
            );
            let err = store
                .apply_update(SettingsUpdateInput {
                    providers,
                    ..Default::default()
                })
                .expect_err(&format!("expected launch arg '{bad_arg}' to fail"));
            assert_eq!(err.reason_code(), "invalid_launch_args");
        }

        assert!(parse_launch_args_string("--verbose --port 4500").is_ok());
        assert!(parse_launch_args_string("acp --login").is_err());
        assert!(parse_launch_args_string("agent --always-approve").is_err());

        // `agy` is forbidden as a K2 adapter (`Item 4b`).
        let mut jev_patch = BTreeMap::new();
        jev_patch.insert(
            "jev".into(),
            ProviderSettingsPatch {
                adapter: Some("agy".into()),
                ..Default::default()
            },
        );
        let err = store
            .apply_update(SettingsUpdateInput {
                providers: jev_patch,
                ..Default::default()
            })
            .expect_err("agy must be rejected for jev K2 adapter");
        assert_eq!(err.reason_code(), "invalid_k2_adapter");
    }

    #[test]
    fn h4_effective_fallback_order_excludes_unsigned_and_held_grok_build() {
        let defaults = GlobalSettings::default();
        assert_eq!(
            defaults.fallback.fallback_order,
            vec!["cursor-agent".to_string(), "agy".to_string()]
        );

        let configured = vec![
            "grok-build".to_string(),
            "cursor-agent".to_string(),
            "agy".to_string(),
        ];

        // Even if grok-build reports signed_in = Some(true), WP-05 acceptance is HELD (OQ-7),
        // so grok-build is excluded; cursor-agent (Some(true)) is kept; agy (Some(false)) excluded.
        let readiness_1 = BTreeMap::from([
            ("grok-build".to_string(), Some(true)),
            ("cursor-agent".to_string(), Some(true)),
            ("agy".to_string(), Some(false)),
        ]);
        assert_eq!(
            compute_effective_fallback_order(&configured, &defaults.providers, &readiness_1),
            vec!["cursor-agent".to_string()]
        );

        // None readiness is also excluded.
        let readiness_2 = BTreeMap::from([
            ("grok-build".to_string(), Some(true)),
            ("cursor-agent".to_string(), None),
            ("agy".to_string(), Some(true)),
        ]);
        assert_eq!(
            compute_effective_fallback_order(&configured, &defaults.providers, &readiness_2),
            vec!["agy".to_string()]
        );
    }

    #[test]
    fn project_scope_and_non_empty_env_inheritance_provenance() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = SettingsStore::new(dir.path().join("settings.json"));

        // Global update: disable askAllWrites=false->true globally.
        store
            .apply_update(SettingsUpdateInput {
                permissions: Some(PermissionSettingsPatch {
                    ask_all_writes: Some(true),
                    ..Default::default()
                }),
                ..Default::default()
            })
            .expect("global update");

        // Project update: override hideThirdPartyAgyModels = true for project "proj-a".
        store
            .apply_update(SettingsUpdateInput {
                project_id: Some("proj-a".into()),
                hide_third_party_agy_models: Some(true),
                ..Default::default()
            })
            .expect("project update");

        let readiness = BTreeMap::from([
            ("cursor-agent".to_string(), Some(true)),
            ("agy".to_string(), Some(true)),
        ]);

        // Blank env vars MUST NOT override (`OQ-5` + Dissent Mitigation 1).
        let view_blank = store
            .view(Some("proj-a"), &readiness, |k| match k {
                "NOUS_KEYCHAIN_DISABLE" => Some("   ".into()),
                "NOUS_AGY_AUTH_MODE" => Some("".into()),
                _ => None,
            })
            .expect("view blank env");
        assert!(view_blank.effective.use_os_keychain);
        assert!(view_blank.effective.hide_third_party_agy_models);
        assert_eq!(
            view_blank.effective.provenance.get("hideThirdPartyAgyModels"),
            Some(&SettingProvenance::Project)
        );
        assert_eq!(
            view_blank.effective.provenance.get("permissions.askAllWrites"),
            Some(&SettingProvenance::Global)
        );
        assert!(view_blank.effective.env_overrides.is_empty());

        // Non-empty env vars act strictly as badged overrides (`provenance == Env`).
        let view_env = store
            .view(Some("proj-a"), &readiness, |k| match k {
                "NOUS_KEYCHAIN_DISABLE" => Some("true".into()),
                "NOUS_AGY_AUTH_MODE" => Some("api_key".into()),
                _ => None,
            })
            .expect("view non-empty env");
        assert!(!view_env.effective.use_os_keychain);
        assert_eq!(
            view_env.effective.provenance.get("useOsKeychain"),
            Some(&SettingProvenance::Env)
        );
        assert_eq!(
            view_env.effective.providers["agy"].auth_mode,
            AuthMode::ApiKey
        );
        assert_eq!(
            view_env.effective.provenance.get("providers.agy.authMode"),
            Some(&SettingProvenance::Env)
        );
        assert_eq!(
            view_env
                .effective
                .env_overrides
                .get("useOsKeychain")
                .map(String::as_str),
            Some("NOUS_KEYCHAIN_DISABLE")
        );
    }
}
