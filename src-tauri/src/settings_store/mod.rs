//! Non-secret T3-style global and project settings persistence (`settings_store`).
//!
//! Literal credentials never enter this store or its JSON representation on disk:
//! `SecretSetting` records only `{ "kind": "keychain", "configured": bool }` or
//! `{ "kind": "env_ref", "envVarName": "<UPPER_IDENT>" }`. Any raw secret string,
//! unknown field (including the removed `crossVendorFallbackConsent`), `"login"`
//! launch argument, `"--always-approve"`, or shell metacharacter is rejected
//! fail-closed.

pub mod types;
pub mod validation;

pub use types::*;
pub use validation::*;

use crate::acp::workspace_cwd::{validate_workspace_cwd, WORKSPACE_CWD_ENV_VAR};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs::{self, symlink_metadata, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use types::MAX_SETTINGS_FILE_BYTES;
use validation::{
    normalize_optional_workspace_cwd, scan_json_for_raw_secrets_and_forbidden_fields,
    validate_binary_path, validate_global_settings_inner, validate_k2_endpoint,
    validate_project_patch, validate_secret_setting, validate_selected_model,
};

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
        if !trimmed.is_empty()
            && let Ok(canon) = validate_workspace_cwd(trimmed) {
                workspace_cwd = Some(canon.to_string_lossy().into_owned());
                provenance.insert("workspaceCwd".into(), SettingProvenance::Env);
                env_overrides.insert("workspaceCwd".into(), WORKSPACE_CWD_ENV_VAR.into());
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
        if let Some(pid) = project_id
            && !is_valid_project_id(pid) {
                return Err(SettingsError::InvalidProjectId);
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
            if let Some(clear_pid) = clear_project_override
                && let Some(proj) = current.projects.get_mut(clear_pid) {
                    proj.workspace_cwd = None;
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
