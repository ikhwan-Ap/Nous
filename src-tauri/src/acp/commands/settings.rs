//! Drop-in operator-window Tauri IPC commands for T3-style settings, OS keychain
//! secret custody, provider diagnostics, K2 one-shot worker dispatch, resumable
//! thread listing (`H9`), and per-replay cross-harness fallback confirmation (`OQ-4`).
//!
//! Auto-discovered and registered by `src-tauri/build.rs` (`discover_acp_command_modules`).

use crate::acp::commands::operator_window;
use crate::acp::integrations::driver_named;
use crate::acp::provider_env::{
    build_k2_worker_spawn_spec, resolve_provider_credential, ActiveSource,
};
use crate::acp::stderr_ring::sanitize_stderr_excerpt;
use crate::acp::thread_index::ResumableThreadRow;
use crate::acp::workspace_cwd::{WorkspaceCwdDto, WorkspaceCwdError};
use crate::acp::{AcpReply, AcpRuntime, HOST_STATE_POISONED};
use crate::contract::Refusal;
use crate::keychain::{
    SecretString, MACOS_KEYCHAIN_VERIFICATION, PLATFORM_VERIFICATION_UNPROVEN,
    WINDOWS_CREDENTIAL_MANAGER_VERIFICATION,
};
use crate::settings_store::{
    resolve_effective_settings, AuthMode, K2AdapterKind, ProviderSettings, SecretSetting,
    SettingsError, SettingsUpdateInput, SettingsViewDto, HELD_FALLBACK_HARNESSES,
    OQ5_OWNER_SKIPPED_STATUS, PROVIDER_IDS,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::State;

pub const K2_DISPATCH_ONCE_CONTRACT_VERSION: &str = "k2_dispatch_once/v1";
const K2_WORKER_TIMEOUT: Duration = Duration::from_secs(60);
const K2_STDOUT_MAX_BYTES: usize = 8 * 1024;
const K2_STDERR_MAX_BYTES: usize = 8 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatusDto {
    pub provider: String,
    pub label: String,
    pub enabled: bool,
    pub installed: bool,
    pub signed_in: Option<bool>,
    pub auth_mode: AuthMode,
    pub auth_mode_decision_status: String,
    pub api_key: SecretSetting,
    pub active_source: ActiveSource,
    pub env_shadowing_keychain: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overriding_env_var: Option<String>,
    pub keyring_available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keyring_reason: Option<String>,
    pub fallback_eligible: bool,
    pub acceptance_held: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adapter: Option<K2AdapterKind>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub endpoint: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub selected_model: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformKeychainVerificationDto {
    pub linux_secret_service: String,
    pub macos_keychain: String,
    pub windows_credential_manager: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDiagnosticLineDto {
    pub provider: String,
    pub label: String,
    pub active_source: ActiveSource,
    pub configured: bool,
    pub env_shadowing_keychain: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overriding_env_var: Option<String>,
    pub installed: bool,
    pub signed_in: Option<bool>,
    pub acceptance_held: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsSnapshotDto {
    pub keyring_available: bool,
    pub keyring_backend: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keyring_reason: Option<String>,
    pub use_os_keychain: bool,
    pub use_os_keychain_decision_status: String,
    pub platform_verification: PlatformKeychainVerificationDto,
    pub providers: Vec<ProviderDiagnosticLineDto>,
    pub active_harness: String,
    pub child_running: bool,
    pub effective_fallback_order: Vec<String>,
    pub stderr_excerpt: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct K2DispatchOnceReplyDto {
    pub contract_version: String,
    pub ok: bool,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capsule_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub active_source: ActiveSource,
    pub exit_code: i32,
}

impl K2DispatchOnceReplyDto {
    fn rejected(reason: &str, active_source: ActiveSource, exit_code: i32) -> Self {
        Self {
            contract_version: K2_DISPATCH_ONCE_CONTRACT_VERSION.to_string(),
            ok: false,
            status: "rejected".to_string(),
            capsule_id: None,
            reason: Some(reason.to_string()),
            active_source,
            exit_code,
        }
    }
}

fn map_settings_error(_err: SettingsError) -> Refusal {
    Refusal::InvalidRequest
}

fn provider_label(provider_id: &str) -> &'static str {
    if let Ok(driver) = driver_named(provider_id) {
        return driver.label();
    }
    match provider_id {
        "jev" => "K2 System One (Jev)",
        _ => "Unknown Provider",
    }
}

fn read_bounded<R: Read>(mut reader: R, limit: usize) -> String {
    let mut buf = vec![0u8; limit];
    let mut total = 0usize;
    while total < limit {
        match reader.read(&mut buf[total..]) {
            Ok(0) => break,
            Ok(n) => total += n,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    buf.truncate(total);
    String::from_utf8_lossy(&buf).into_owned()
}

fn resolve_repo_root(runtime: &AcpRuntime) -> PathBuf {
    if let Ok(explicit) = std::env::var("NOUS_ROOT") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_dir() {
                return p;
            }
        }
    }
    let cwd = runtime.workspace_cwd();
    if cwd.join("architecture/src/scripts/k2-dispatch-once.ts").is_file() {
        return cwd;
    }
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or(cwd)
}

pub fn settings_get_impl(
    runtime: &AcpRuntime,
    project_id: Option<&str>,
) -> Result<SettingsViewDto, Refusal> {
    if runtime.is_state_poisoned() {
        return Err(Refusal::HostUnavailable);
    }
    let global = runtime.settings_store().load().map_err(map_settings_error)?;
    let readiness = runtime.harness_readiness_map_for_project(&global, project_id);
    runtime
        .settings_store()
        .view(project_id, &readiness, |k| std::env::var(k).ok())
        .map_err(map_settings_error)
}

pub fn settings_update_impl(
    runtime: &AcpRuntime,
    patch: SettingsUpdateInput,
) -> Result<SettingsViewDto, Refusal> {
    settings_update_impl_with_hook(runtime, patch, || {})
}

pub(in crate::acp) fn settings_update_impl_with_hook<H>(
    runtime: &AcpRuntime,
    patch: SettingsUpdateInput,
    before_sync_hook: H,
) -> Result<SettingsViewDto, Refusal>
where
    H: FnOnce(),
{
    if runtime.is_state_poisoned() {
        return Err(Refusal::HostUnavailable);
    }
    let project_id = patch.project_id.clone();
    let bound_project = runtime.bound_project_id();
    let applies_to_runtime =
        project_id.is_none() || project_id.as_deref() == bound_project.as_deref();
    let workspace_cwd_applies_to_runtime = applies_to_runtime || bound_project.is_none();
    let mutates_workspace_cwd =
        patch.workspace_cwd.is_some() || patch.clear_project_overrides == Some(true);
    let patch_sets_workspace_cwd = patch.workspace_cwd.is_some();
    if mutates_workspace_cwd && runtime.has_running_or_loading_thread() {
        return Err(Refusal::RequestConflict);
    }
    let settings_snapshot =
        crate::acp::workspace_cwd::snapshot_settings(runtime.settings_store())
            .map_err(map_settings_error)?;
    let prev_global = &settings_snapshot.global;
    let prev_policy = runtime.permission_policy();
    let empty_readiness = BTreeMap::new();
    let prev_runtime_effective = resolve_effective_settings(
        prev_global,
        bound_project.as_deref(),
        &empty_readiness,
        |k| std::env::var(k).ok(),
    );
    let prev_auto_fb = prev_runtime_effective.fallback.auto_fallback_enabled;
    let cwd_project = bound_project.as_deref().or(project_id.as_deref());
    let prev_workspace_cwd = if cwd_project == bound_project.as_deref() {
        prev_runtime_effective.workspace_cwd.clone()
    } else {
        resolve_effective_settings(
            prev_global,
            cwd_project,
            &empty_readiness,
            |k| std::env::var(k).ok(),
        )
        .workspace_cwd
    };

    let updated_global = runtime
        .settings_store()
        .apply_update(patch)
        .map_err(map_settings_error)?;

    before_sync_hook();

    if workspace_cwd_applies_to_runtime && mutates_workspace_cwd {
        let next_workspace_cwd = resolve_effective_settings(
            &updated_global,
            cwd_project,
            &empty_readiness,
            |k| std::env::var(k).ok(),
        )
        .workspace_cwd;
        if patch_sets_workspace_cwd || next_workspace_cwd != prev_workspace_cwd {
            let preserve_current_when_unset =
                prev_workspace_cwd.is_none() && next_workspace_cwd.is_none();
            if let Err(err) = runtime.sync_workspace_cwd_from_settings_for_project(
                &updated_global,
                cwd_project,
                preserve_current_when_unset,
            ) {
                crate::acp::workspace_cwd::restore_settings_snapshot(
                    runtime.settings_store(),
                    &settings_snapshot,
                );
                return Err(match err {
                    WorkspaceCwdError::ThreadRunning => Refusal::RequestConflict,
                    _ => Refusal::HostUnavailable,
                });
            }
        }
    }

    if applies_to_runtime {
        runtime.invalidate_stale_child_if_idle();
    }

    let readiness = runtime.harness_readiness_map_for_project(&updated_global, project_id.as_deref());
    let effective = resolve_effective_settings(
        &updated_global,
        project_id.as_deref(),
        &readiness,
        |k| std::env::var(k).ok(),
    );

    if applies_to_runtime {
        let bound_effective_owned;
        let runtime_effective = if project_id.as_deref() == bound_project.as_deref() {
            &effective
        } else {
            bound_effective_owned = resolve_effective_settings(
                &updated_global,
                bound_project.as_deref(),
                &empty_readiness,
                |k| std::env::var(k).ok(),
            );
            &bound_effective_owned
        };

        let next_policy = runtime_effective.permissions.to_permission_policy();
        if next_policy != prev_policy {
            runtime
                .try_update_permission_policy(
                    next_policy.auto_allow_workspace,
                    next_policy.ask_pathless_commands,
                    Some(next_policy.ask_all_writes),
                )
                .map_err(|_| Refusal::HostUnavailable)?;
        }

        let next_auto_fb = runtime_effective.fallback.auto_fallback_enabled;
        if next_auto_fb != prev_auto_fb {
            let harness = runtime.active_harness_name();
            runtime.record(
                "acp.policy",
                "permission_policy_changed",
                json!({
                    "label": "Auto fallback policy changed",
                    "harness": harness,
                    "decision": if next_auto_fb { "allowed" } else { "denied" },
                    "reasonCode": "auto_fallback_changed",
                    "status": "active",
                }),
            );
        }
    }

    let project_override = project_id
        .as_deref()
        .and_then(|pid| updated_global.projects.get(pid).cloned());
    Ok(SettingsViewDto {
        global: updated_global,
        project_id,
        project_override,
        effective,
    })
}

pub fn provider_status_impl(
    runtime: &AcpRuntime,
    project_id: Option<&str>,
) -> Result<Vec<ProviderStatusDto>, Refusal> {
    if runtime.is_state_poisoned() {
        return Err(Refusal::HostUnavailable);
    }
    let global = runtime.settings_store().load().map_err(map_settings_error)?;
    let entries = runtime.harness_readiness_entries(&global, project_id);
    let readiness: BTreeMap<String, Option<bool>> = entries
        .iter()
        .map(|(k, v)| (k.clone(), v.signed_in))
        .collect();
    let view = runtime
        .settings_store()
        .view(project_id, &readiness, |k| std::env::var(k).ok())
        .map_err(map_settings_error)?;
    let mut rows = Vec::with_capacity(PROVIDER_IDS.len());

    for id in PROVIDER_IDS {
        let p_settings = view
            .effective
            .providers
            .get(*id)
            .cloned()
            .unwrap_or_else(|| ProviderSettings::default_for(id));
        let (installed, signed_in, cli_signed_in) = if *id == "jev" {
            let custom = p_settings.binary_path.trim();
            let has_node = custom.is_empty() || Path::new(custom).is_file();
            (has_node, None, None)
        } else {
            let bin = runtime.resolve_provider_binary(id, Some(&p_settings));
            let entry = entries.get(*id).copied().unwrap_or_default();
            (bin.is_some(), entry.signed_in, entry.cli_signed_in)
        };
        let cred = resolve_provider_credential(
            id,
            &p_settings,
            view.effective.use_os_keychain,
            cli_signed_in,
            runtime.keychain().as_ref(),
            |k| std::env::var(k).ok(),
        );
        let api_key_view = match &p_settings.api_key {
            SecretSetting::LiteralRef { .. } => SecretSetting::LiteralRef {
                configured: cred.keychain_configured,
            },
            SecretSetting::EnvRef { env_var_name } => SecretSetting::EnvRef {
                env_var_name: env_var_name.clone(),
            },
        };
        let acceptance_held = HELD_FALLBACK_HARNESSES.contains(id);
        let fallback_eligible = view
            .effective
            .effective_fallback_order
            .iter()
            .any(|h| h == id);

        rows.push(ProviderStatusDto {
            provider: (*id).to_string(),
            label: provider_label(id).to_string(),
            enabled: p_settings.enabled,
            installed,
            signed_in,
            auth_mode: p_settings.auth_mode,
            auth_mode_decision_status: OQ5_OWNER_SKIPPED_STATUS.to_string(),
            api_key: api_key_view,
            active_source: cred.active_source,
            env_shadowing_keychain: cred.env_shadowing_keychain,
            overriding_env_var: cred.overriding_env_var,
            keyring_available: cred.keyring_available,
            keyring_reason: cred.keyring_reason.map(str::to_string),
            fallback_eligible,
            acceptance_held,
            adapter: p_settings.adapter,
            endpoint: p_settings.endpoint,
            selected_model: p_settings.selected_model,
        });
    }
    Ok(rows)
}

pub fn secret_set_impl(
    runtime: &AcpRuntime,
    provider: &str,
    secret: &str,
) -> Result<ProviderStatusDto, Refusal> {
    if runtime.is_state_poisoned() {
        return Err(Refusal::HostUnavailable);
    }
    let trimmed_provider = provider.trim();
    if !PROVIDER_IDS.contains(&trimmed_provider) {
        return Err(Refusal::InvalidRequest);
    }
    let Some(secret_str) = SecretString::new(secret) else {
        return Err(Refusal::InvalidRequest);
    };
    runtime
        .keychain()
        .set(trimmed_provider, &secret_str)
        .map_err(|_| Refusal::HostUnavailable)?;
    runtime
        .settings_store()
        .set_keychain_configured(trimmed_provider, true)
        .map_err(map_settings_error)?;
    runtime.invalidate_stale_child_if_idle();
    runtime.clear_observed_auth(trimmed_provider);
    let bound_project = runtime.bound_project_id();
    let all = provider_status_impl(runtime, bound_project.as_deref())?;
    all.into_iter()
        .find(|row| row.provider == trimmed_provider)
        .ok_or(Refusal::InvalidRequest)
}

pub fn secret_delete_impl(
    runtime: &AcpRuntime,
    provider: &str,
) -> Result<ProviderStatusDto, Refusal> {
    if runtime.is_state_poisoned() {
        return Err(Refusal::HostUnavailable);
    }
    let trimmed_provider = provider.trim();
    if !PROVIDER_IDS.contains(&trimmed_provider) {
        return Err(Refusal::InvalidRequest);
    }
    runtime
        .keychain()
        .delete(trimmed_provider)
        .map_err(|_| Refusal::HostUnavailable)?;
    runtime
        .settings_store()
        .set_keychain_configured(trimmed_provider, false)
        .map_err(map_settings_error)?;
    runtime.invalidate_stale_child_if_idle();
    runtime.clear_observed_auth(trimmed_provider);
    let bound_project = runtime.bound_project_id();
    let all = provider_status_impl(runtime, bound_project.as_deref())?;
    all.into_iter()
        .find(|row| row.provider == trimmed_provider)
        .ok_or(Refusal::InvalidRequest)
}

pub fn diagnostics_snapshot_impl(
    runtime: &AcpRuntime,
    project_id: Option<&str>,
) -> Result<DiagnosticsSnapshotDto, Refusal> {
    if runtime.is_state_poisoned() {
        return Err(Refusal::HostUnavailable);
    }
    let view = settings_get_impl(runtime, project_id)?;
    let statuses = provider_status_impl(runtime, project_id)?;
    let kc_status = runtime.keychain().probe_availability();

    let providers = statuses
        .into_iter()
        .map(|st| {
            let configured = match st.api_key {
                SecretSetting::LiteralRef { configured } => configured,
                SecretSetting::EnvRef { .. } => st.active_source == ActiveSource::Env,
            };
            ProviderDiagnosticLineDto {
                provider: st.provider,
                label: st.label,
                active_source: st.active_source,
                configured,
                env_shadowing_keychain: st.env_shadowing_keychain,
                overriding_env_var: st.overriding_env_var,
                installed: st.installed,
                signed_in: st.signed_in,
                acceptance_held: st.acceptance_held,
            }
        })
        .collect();

    let linux_verif = if cfg!(target_os = "linux") && kc_status.is_available() {
        "available".to_string()
    } else {
        PLATFORM_VERIFICATION_UNPROVEN.to_string()
    };

    Ok(DiagnosticsSnapshotDto {
        keyring_available: kc_status.is_available(),
        keyring_backend: kc_status.backend_label().to_string(),
        keyring_reason: kc_status.reason().map(str::to_string),
        use_os_keychain: view.effective.use_os_keychain,
        use_os_keychain_decision_status: OQ5_OWNER_SKIPPED_STATUS.to_string(),
        platform_verification: PlatformKeychainVerificationDto {
            linux_secret_service: linux_verif,
            macos_keychain: MACOS_KEYCHAIN_VERIFICATION.to_string(),
            windows_credential_manager: WINDOWS_CREDENTIAL_MANAGER_VERIFICATION.to_string(),
        },
        providers,
        active_harness: runtime.active_harness_name(),
        child_running: runtime.is_child_running(),
        effective_fallback_order: view.effective.effective_fallback_order,
        stderr_excerpt: runtime.stderr_excerpt(),
    })
}

pub fn k2_dispatch_once_impl(
    runtime: &AcpRuntime,
    project_slug: &str,
    holder_id: Option<&str>,
) -> K2DispatchOnceReplyDto {
    if runtime.is_state_poisoned() {
        return K2DispatchOnceReplyDto::rejected(HOST_STATE_POISONED, ActiveSource::None, 1);
    }
    let view = match settings_get_impl(runtime, Some(project_slug)) {
        Ok(v) => v,
        Err(_) => return K2DispatchOnceReplyDto::rejected("invalid_args", ActiveSource::None, 2),
    };
    let jev_settings = view
        .effective
        .providers
        .get("jev")
        .cloned()
        .unwrap_or_else(|| ProviderSettings::default_for("jev"));
    let default_holder = format!("nous-k2-once:{}", std::process::id());
    let holder = holder_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&default_holder);
    let repo_root = resolve_repo_root(runtime);

    let (spec, cred) = match build_k2_worker_spawn_spec(
        &repo_root,
        project_slug,
        holder,
        &jev_settings,
        view.effective.use_os_keychain,
        runtime.keychain().as_ref(),
        |k| std::env::var(k).ok(),
    ) {
        Ok(pair) => pair,
        Err(reason) => {
            let code = if reason == "invalid_args" { 2 } else { 3 };
            return K2DispatchOnceReplyDto::rejected(&reason, ActiveSource::None, code);
        }
    };

    let mut cmd = Command::new(&spec.program);
    spec.apply_to_command(&mut cmd);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let Ok(mut child) = cmd.spawn() else {
        return K2DispatchOnceReplyDto::rejected("dispatch_failed", cred.active_source, 1);
    };

    let stdout_handle = child
        .stdout
        .take()
        .map(|s| std::thread::spawn(move || read_bounded(s, K2_STDOUT_MAX_BYTES)));
    let stderr_handle = child
        .stderr
        .take()
        .map(|s| std::thread::spawn(move || read_bounded(s, K2_STDERR_MAX_BYTES)));

    let deadline = Instant::now() + K2_WORKER_TIMEOUT;
    let exit_status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };

    let Some(status) = exit_status else {
        drop(stdout_handle);
        drop(stderr_handle);
        return K2DispatchOnceReplyDto::rejected("timeout", cred.active_source, 1);
    };

    let stdout = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let stderr = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let _sanitized_stderr = sanitize_stderr_excerpt(&stderr, &[]);
    let exit_code = status.code().unwrap_or(1);

    if let Some(first_line) = stdout.lines().find(|l| !l.trim().is_empty())
        && let Ok(parsed) = serde_json::from_str::<serde_json::Value>(first_line.trim()) {
            let ver = parsed
                .get("contractVersion")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            let ok = parsed
                .get("ok")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            let st_str = parsed
                .get("status")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("rejected");
            let capsule_id = parsed
                .get("capsuleId")
                .and_then(serde_json::Value::as_str)
                .map(str::to_string);
            let reason = parsed
                .get("reason")
                .and_then(serde_json::Value::as_str)
                .map(str::to_string);
            let active_source = parsed
                .get("activeSource")
                .and_then(|v| serde_json::from_value::<ActiveSource>(v.clone()).ok())
                .unwrap_or(cred.active_source);
            if ver == K2_DISPATCH_ONCE_CONTRACT_VERSION
                && matches!(st_str, "claimed" | "empty" | "rejected")
            {
                return K2DispatchOnceReplyDto {
                    contract_version: K2_DISPATCH_ONCE_CONTRACT_VERSION.to_string(),
                    ok,
                    status: st_str.to_string(),
                    capsule_id,
                    reason,
                    active_source,
                    exit_code,
                };
            }
        }

    K2DispatchOnceReplyDto::rejected("dispatch_failed", cred.active_source, exit_code.max(1))
}

pub fn get_workspace_cwd_impl(
    runtime: &AcpRuntime,
    project_id: Option<&str>,
) -> Result<WorkspaceCwdDto, Refusal> {
    runtime.get_workspace_cwd(project_id)
}

pub fn set_workspace_cwd_impl(
    runtime: &AcpRuntime,
    path: &str,
    project_id: Option<&str>,
) -> Result<WorkspaceCwdDto, WorkspaceCwdError> {
    runtime.set_workspace_cwd(path, project_id)
}

#[tauri::command]
pub async fn acp_get_workspace_cwd(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    project_id: Option<String>,
) -> Result<WorkspaceCwdDto, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    tauri::async_runtime::spawn_blocking(move || {
        get_workspace_cwd_impl(&runtime, project_id.as_deref())
    })
    .await
    .map_err(|_| Refusal::HostUnavailable)?
}

#[tauri::command]
pub async fn acp_set_workspace_cwd(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    path: String,
    project_id: Option<String>,
) -> Result<WorkspaceCwdDto, WorkspaceCwdError> {
    if !operator_window(&window) {
        return Err(WorkspaceCwdError::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    tauri::async_runtime::spawn_blocking(move || {
        set_workspace_cwd_impl(&runtime, &path, project_id.as_deref())
    })
    .await
    .map_err(|_| WorkspaceCwdError::HostUnavailable)?
}

#[tauri::command]
pub async fn acp_settings_get(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    project_id: Option<String>,
) -> Result<SettingsViewDto, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    tauri::async_runtime::spawn_blocking(move || {
        settings_get_impl(&runtime, project_id.as_deref())
    })
    .await
    .map_err(|_| Refusal::HostUnavailable)?
}

#[tauri::command]
pub async fn acp_settings_update(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    patch: SettingsUpdateInput,
) -> Result<SettingsViewDto, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    tauri::async_runtime::spawn_blocking(move || settings_update_impl(&runtime, patch))
        .await
        .map_err(|_| Refusal::HostUnavailable)?
}

#[tauri::command]
pub async fn acp_secret_set(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    provider: String,
    secret: String,
) -> Result<ProviderStatusDto, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    tauri::async_runtime::spawn_blocking(move || secret_set_impl(&runtime, &provider, &secret))
        .await
        .map_err(|_| Refusal::HostUnavailable)?
}

#[tauri::command]
pub async fn acp_secret_delete(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    provider: String,
) -> Result<ProviderStatusDto, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    tauri::async_runtime::spawn_blocking(move || secret_delete_impl(&runtime, &provider))
        .await
        .map_err(|_| Refusal::HostUnavailable)?
}

#[tauri::command]
pub async fn acp_provider_status(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    project_id: Option<String>,
) -> Result<Vec<ProviderStatusDto>, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    tauri::async_runtime::spawn_blocking(move || {
        provider_status_impl(&runtime, project_id.as_deref())
    })
    .await
    .map_err(|_| Refusal::HostUnavailable)?
}

#[tauri::command]
pub async fn acp_diagnostics_snapshot(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    project_id: Option<String>,
) -> Result<DiagnosticsSnapshotDto, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    tauri::async_runtime::spawn_blocking(move || {
        diagnostics_snapshot_impl(&runtime, project_id.as_deref())
    })
    .await
    .map_err(|_| Refusal::HostUnavailable)?
}

#[tauri::command]
pub async fn acp_k2_dispatch_once(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    project_slug: String,
    holder_id: Option<String>,
) -> Result<K2DispatchOnceReplyDto, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    tauri::async_runtime::spawn_blocking(move || {
        if runtime.is_state_poisoned() {
            return Err(Refusal::HostUnavailable);
        }
        Ok(k2_dispatch_once_impl(
            &runtime,
            &project_slug,
            holder_id.as_deref(),
        ))
    })
    .await
    .map_err(|_| Refusal::HostUnavailable)?
}

#[tauri::command]
pub async fn acp_respond_fallback_replay(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    request_id: String,
    confirmed: bool,
) -> Result<AcpReply, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    Ok(tauri::async_runtime::spawn_blocking(move || {
        runtime.respond_fallback_replay(&request_id, confirmed)
    })
    .await
    .unwrap_or_else(|_| AcpReply::failure("not_running")))
}

#[tauri::command]
pub async fn acp_list_resumable(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
) -> Result<Vec<ResumableThreadRow>, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    Ok(
        tauri::async_runtime::spawn_blocking(move || runtime.list_resumable())
            .await
            .unwrap_or_default(),
    )
}

#[tauri::command]
pub async fn acp_continue_thread(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    prior_execution_id: String,
    target_harness: String,
    session: Option<String>,
) -> Result<AcpReply, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    Ok(tauri::async_runtime::spawn_blocking(move || {
        runtime.continue_thread(&prior_execution_id, &target_harness, session.as_deref())
    })
    .await
    .unwrap_or_else(|_| AcpReply::failure("not_running")))
}
