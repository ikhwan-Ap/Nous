// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Non-secret settings DTOs, constants, and defaults (`settings_store/types.rs`).

use crate::acp::permissions::PermissionPolicy;
use crate::acp::workspace_cwd::WorkspaceCwdError;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;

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

pub(super) const MAX_SETTINGS_FILE_BYTES: u64 = 256 * 1024;
pub(super) const MAX_LAUNCH_ARGS: usize = 32;
pub(super) const MAX_LAUNCH_ARG_LEN: usize = 256;
pub(super) const MAX_BINARY_PATH_LEN: usize = 512;
pub(super) const MAX_ENDPOINT_LEN: usize = 512;
pub(super) const MAX_MODEL_ID_LEN: usize = 120;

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

pub(super) fn default_providers_map() -> BTreeMap<String, ProviderSettings> {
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
