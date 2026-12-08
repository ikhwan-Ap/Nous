// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! ACP harness discovery, catalog/readiness reporting, driver policy helpers,
//! and model / `configOptions` / context-status operations.

use super::cli_discovery;
use super::context_bridge::ContextStatusDto;
use super::integrations::antigravity::agy_model_from_env;
use super::integrations::claude::{claude_model_from_env, is_forbidden_claude_mode};
use super::integrations::cursor::cursor_model_from_env;
use super::integrations::grok::grok_model_from_env;
use super::integrations::{driver_named, HarnessDriver, ALL_HARNESSES};
use super::provider_env::{
    is_third_party_agy_model_id, resolve_provider_credential, HarnessPolicy,
};
use super::turn_watchdog::mark_all_threads_for_session_recovery_in_rt;
use super::{
    config_option_value_ok, parse_config_option_dto, usable_id, version_line, AcpReply, AcpRuntime,
    ConfigOptionDto, HarnessCard, HarnessReadinessEntry, ModelChoice, ModelState,
    HOST_STATE_POISONED,
};
use crate::settings_store::{resolve_effective_settings, GlobalSettings, ProviderSettings};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

pub(in crate::acp) fn initial_model_for_harness(harness: &str) -> String {
    match harness {
        "grok-build" => grok_model_from_env(),
        "cursor-agent" => cursor_model_from_env(),
        "agy" => agy_model_from_env(),
        "claude-code" => claude_model_from_env(),
        _ => String::new(),
    }
}

impl AcpRuntime {
    pub(in crate::acp) fn has_driver_override(&self, kind: &str) -> bool {
        #[cfg(test)]
        {
            self.shared
                .driver_overrides_for_test
                .lock()
                .ok()
                .is_some_and(|map| map.contains_key(kind))
        }
        #[cfg(not(test))]
        {
            let _ = kind;
            false
        }
    }

    pub(in crate::acp) fn with_driver<R>(
        &self,
        kind: &str,
        f: impl FnOnce(&dyn HarnessDriver) -> R,
    ) -> Result<R, &'static str> {
        #[cfg(test)]
        {
            let override_driver = self
                .shared
                .driver_overrides_for_test
                .lock()
                .ok()
                .and_then(|map| map.get(kind).cloned());
            if let Some(driver) = override_driver {
                return Ok(f(driver.as_ref()));
            }
        }
        let driver = driver_named(kind)?;
        Ok(f(driver))
    }

    pub(in crate::acp) fn session_load_timeout_for(&self, harness_kind: &str) -> Duration {
        #[cfg(test)]
        {
            if let Ok(rt) = self.shared.lock_runtime()
                && !rt.session_load_timeout.is_zero() {
                    return rt.session_load_timeout;
                }
        }
        self.with_driver(harness_kind, |driver| driver.session_load_timeout())
            .unwrap_or(Duration::from_secs(90))
    }

    pub(in crate::acp) fn session_new_timeout_for(&self, harness_kind: &str) -> Duration {
        self.with_driver(harness_kind, |driver| driver.session_new_timeout())
            .unwrap_or(Duration::from_secs(90))
    }

    pub(in crate::acp) fn harness_policy_for(&self, harness_kind: &str) -> HarnessPolicy {
        if self.shared.is_poisoned() {
            return HarnessPolicy::fail_closed();
        }
        let bound_project = self.bound_project_id();
        let global = self.shared.settings_store.load().unwrap_or_default();
        let empty_readiness = BTreeMap::new();
        let effective = resolve_effective_settings(
            &global,
            bound_project.as_deref(),
            &empty_readiness,
            |k| std::env::var(k).ok(),
        );
        let auth_mode = effective
            .providers
            .get(harness_kind)
            .map(|p| p.auth_mode)
            .unwrap_or_default();
        HarnessPolicy {
            auth_mode,
            hide_third_party_agy_models: effective.hide_third_party_agy_models,
            use_os_keychain: effective.use_os_keychain,
        }
    }

    pub(in crate::acp) fn normalize_options_for_harness(
        &self,
        harness_kind: &str,
        raw: &[ConfigOptionDto],
    ) -> Vec<ConfigOptionDto> {
        let policy = self.harness_policy_for(harness_kind);
        self.with_driver(harness_kind, |driver| {
            driver.normalize_config_options(raw, &policy)
        })
        .unwrap_or_else(|_| raw.to_vec())
    }

    #[cfg(test)]
    pub(in crate::acp) fn resolve_provider_binary_with_path(
        &self,
        kind: &str,
        settings: Option<&ProviderSettings>,
        search_path: Option<&str>,
    ) -> Option<PathBuf> {
        if let Some(cfg) = settings {
            let custom = cfg.binary_path.trim();
            if !custom.is_empty() {
                let candidate = PathBuf::from(custom);
                return cli_discovery::is_custom_binary_runnable(&candidate).then_some(candidate);
            }
        }
        let Some(path_str) = search_path else {
            let _ = self.with_driver(kind, |driver| driver.binary_names());
            return None;
        };
        self.with_driver(kind, |driver| {
            cli_discovery::resolve_binary_in_path(driver.binary_names(), path_str)
        })
        .ok()
        .flatten()
    }

    pub(in crate::acp) fn resolve_provider_binary(
        &self,
        kind: &str,
        settings: Option<&ProviderSettings>,
    ) -> Option<PathBuf> {
        #[cfg(test)]
        {
            self.resolve_provider_binary_with_path(kind, settings, None)
        }
        #[cfg(not(test))]
        {
            if let Some(cfg) = settings {
                let custom = cfg.binary_path.trim();
                if !custom.is_empty() {
                    let candidate = PathBuf::from(custom);
                    return cli_discovery::is_custom_binary_runnable(&candidate)
                        .then_some(candidate);
                }
            }
            self.with_driver(kind, |driver| {
                cli_discovery::resolve_binary_from_env(driver.binary_names(), |k| {
                    std::env::var(k).ok()
                })
            })
            .ok()
            .flatten()
        }
    }

    pub(in crate::acp) fn probe_native_cli_signed_in(
        &self,
        kind: &str,
        binary: Option<&Path>,
    ) -> Option<bool> {
        #[cfg(test)]
        {
            if let Some(overridden) = self
                .shared
                .signed_in_overrides_for_test
                .lock()
                .ok()
                .and_then(|map| map.get(kind).copied())
            {
                return overridden;
            }
        }
        if kind == "grok-build" {
            return None;
        }
        #[cfg(test)]
        {
            let _ = binary;
            None
        }
        #[cfg(not(test))]
        {
            binary.and_then(|path| {
                self.with_driver(kind, |d| d.check_signed_in(path))
                    .ok()
                    .flatten()
            })
        }
    }

    pub fn harness_readiness_entries(
        &self,
        global: &GlobalSettings,
        project_id: Option<&str>,
    ) -> BTreeMap<String, HarnessReadinessEntry> {
        if self.shared.is_poisoned() {
            return BTreeMap::new();
        }
        let (active, ready, reason, observed_auth) = match self.shared.lock_runtime() {
            Ok(rt) => (
                rt.meta.harness.clone(),
                rt.meta.ready,
                rt.meta.reason.clone(),
                rt.observed_auth.clone(),
            ),
            Err(_) => (
                String::new(),
                false,
                Some(HOST_STATE_POISONED.to_string()),
                BTreeMap::new(),
            ),
        };
        let empty_map = BTreeMap::new();
        let prelim =
            resolve_effective_settings(global, project_id, &empty_map, |k| std::env::var(k).ok());
        let mut out = BTreeMap::new();
        for driver in ALL_HARNESSES {
            let kind = driver.kind();
            let p_settings = prelim
                .providers
                .get(kind)
                .cloned()
                .unwrap_or_else(|| ProviderSettings::default_for(kind));
            let binary = self.resolve_provider_binary(kind, Some(&p_settings));
            let cli_signed_in = self.probe_native_cli_signed_in(kind, binary.as_deref());
            let cred = resolve_provider_credential(
                kind,
                &p_settings,
                prelim.use_os_keychain,
                cli_signed_in,
                self.shared.keychain.as_ref(),
                |k| std::env::var(k).ok(),
            );
            let signed_in = if active == kind && reason.as_deref() == Some("auth_required") {
                Some(false)
            } else if (cred.has_secret() && binary.is_some()) || (active == kind && ready) {
                Some(true)
            } else if cli_signed_in.is_some() {
                cli_signed_in
            } else if binary.is_some() {
                observed_auth.get(kind).copied()
            } else {
                None
            };
            out.insert(
                kind.to_string(),
                HarnessReadinessEntry {
                    cli_signed_in,
                    signed_in,
                },
            );
        }
        out
    }

    pub fn harness_readiness_map_for_project(
        &self,
        global: &GlobalSettings,
        project_id: Option<&str>,
    ) -> BTreeMap<String, Option<bool>> {
        self.harness_readiness_entries(global, project_id)
            .into_iter()
            .map(|(k, v)| (k, v.signed_in))
            .collect()
    }

    pub fn harness_readiness_map(&self, global: &GlobalSettings) -> BTreeMap<String, Option<bool>> {
        let bound = self.bound_project_id();
        self.harness_readiness_map_for_project(global, bound.as_deref())
    }

    pub fn catalog(self: &Arc<Self>) -> Vec<HarnessCard> {
        if self.shared.is_poisoned() {
            return Vec::new();
        }
        let bound_project = self.bound_project_id();
        let global = self.shared.settings_store.load().unwrap_or_default();
        let readiness = self.harness_readiness_map_for_project(&global, bound_project.as_deref());
        let effective = resolve_effective_settings(
            &global,
            bound_project.as_deref(),
            &readiness,
            |k| std::env::var(k).ok(),
        );
        ALL_HARNESSES
            .iter()
            .map(|driver| {
                let kind = driver.kind();
                let p_settings = effective.providers.get(kind);
                let binary = self.resolve_provider_binary(kind, p_settings);
                let signed_in = readiness.get(kind).copied().flatten();
                HarnessCard {
                    kind: kind.to_string(),
                    label: driver.label().to_string(),
                    installed: binary.is_some(),
                    version: binary
                        .as_ref()
                        .and_then(|path| version_line(path))
                        .unwrap_or_default(),
                    signed_in,
                    auth_hint: driver.auth_hint().to_string(),
                }
            })
            .collect()
    }

    pub fn select(self: &Arc<Self>, kind: &str) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        if driver_named(kind).is_err() {
            return AcpReply::failure("harness_unsupported");
        }
        let running = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            rt.threads.iter().any(|thread| thread.status == "running")
        };
        if running {
            return AcpReply::failure("thread_running");
        }
        self.stop_child(Duration::from_secs(2));
        let Ok(mut rt) = self.shared.lock_runtime() else {
            return AcpReply::failure(HOST_STATE_POISONED);
        };
        mark_all_threads_for_session_recovery_in_rt(&mut rt);
        rt.meta.harness = kind.to_string();
        rt.meta.model = initial_model_for_harness(kind);
        rt.meta.models.clear();
        rt.meta.ready = false;
        rt.meta.reason = None;
        rt.meta.error_code = None;
        rt.meta.error_message = None;
        AcpReply::success(None, kind, "selected")
    }

    pub fn model_state(&self) -> ModelState {
        if self.shared.is_poisoned() {
            return ModelState {
                current: "default".into(),
                options: Vec::new(),
            };
        }
        let Ok(rt) = self.shared.lock_runtime() else {
            return ModelState {
                current: "default".into(),
                options: Vec::new(),
            };
        };
        let meta = &rt.meta;
        let mut options = vec![ModelChoice {
            id: "default".into(),
            label: "Provider default".into(),
        }];
        for choice in &meta.models {
            if !options.iter().any(|item| item.id == choice.id) {
                options.push(choice.clone());
            }
        }
        if !meta.model.is_empty() && !options.iter().any(|item| item.id == meta.model) {
            options.push(ModelChoice {
                id: meta.model.clone(),
                label: meta.model.clone(),
            });
        }
        ModelState {
            current: if meta.model.is_empty() {
                "default".into()
            } else {
                meta.model.clone()
            },
            options,
        }
    }

    pub fn set_model(self: &Arc<Self>, model: &str) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        let chosen = if model == "default" {
            String::new()
        } else {
            model.to_string()
        };
        let (target_harness, last_execution_id, session_id, thread_model_ids, advertised) = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            if let Some(last) = rt.threads.last() {
                let listed: Vec<String> = last
                    .config_options
                    .iter()
                    .find(|opt| opt.id == "model" || opt.category == "model")
                    .map(|opt| opt.options.iter().map(|c| c.id.clone()).collect())
                    .unwrap_or_default();
                let sid = if last.acp_session_id.is_empty() {
                    None
                } else {
                    Some(last.acp_session_id.clone())
                };
                (
                    last.harness.clone(),
                    Some(last.execution_id.clone()),
                    sid,
                    listed,
                    rt.meta.models.clone(),
                )
            } else {
                (
                    rt.meta.harness.clone(),
                    None,
                    None,
                    Vec::new(),
                    rt.meta.models.clone(),
                )
            }
        };
        let driver_ok = self
            .with_driver(&target_harness, |driver| driver.accept_model(&chosen))
            .unwrap_or(false);
        if !driver_ok {
            return AcpReply::failure("model_rejected");
        }
        if target_harness == "agy"
            && is_third_party_agy_model_id(&chosen)
            && self.harness_policy_for("agy").hide_third_party_agy_models
        {
            return AcpReply::failure("model_rejected");
        }
        if !chosen.is_empty() {
            if !thread_model_ids.is_empty() {
                if !thread_model_ids.iter().any(|id| id == &chosen) {
                    return AcpReply::failure("model_rejected");
                }
            } else if !advertised.is_empty() && !advertised.iter().any(|item| item.id == chosen) {
                return AcpReply::failure("model_rejected");
            }
        }
        if !chosen.is_empty()
            && let Some(session_id) = session_id
                && let Err(err) = self.request(
                    "session/set_config_option",
                    json!({
                        "sessionId": session_id,
                        "configId": "model",
                        "value": chosen,
                    }),
                    Duration::from_secs(15),
                ) {
                    if err.reason == HOST_STATE_POISONED {
                        return AcpReply::failure(HOST_STATE_POISONED);
                    }
                    return AcpReply::failure("model_rejected");
                }
        {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            if let Some(ref exec_id) = last_execution_id
                && let Some(thread) = rt.threads.iter_mut().find(|t| t.execution_id == *exec_id) {
                    if chosen.is_empty() {
                        thread.selected_model = None;
                        thread.selected_options.remove("model");
                    } else {
                        thread.selected_model = Some(chosen.clone());
                        thread.selected_options.remove("model");
                        for opt in &mut thread.config_options {
                            if opt.id == "model" || opt.category == "model" {
                                opt.current_value = Some(chosen.clone());
                            }
                        }
                    }
                }
            rt.meta.model = chosen;
        }
        if let Some(ref exec_id) = last_execution_id {
            self.persist_thread_index_row(exec_id);
        }
        AcpReply::success(None, &target_harness, "model")
    }

    /// Dynamically switch a harness-advertised session config option or mode.
    ///
    /// Uses `session/set_mode` when `config_id == "mode"` and the open session
    /// advertised ACP `modes`, otherwise `session/set_config_option`.
    pub fn set_option(
        self: &Arc<Self>,
        execution_id: &str,
        config_id: &str,
        value: &str,
    ) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        if !usable_id(execution_id) || !usable_id(config_id) || !config_option_value_ok(value) {
            return AcpReply::failure("invalid_input");
        }
        let (acp_session_id, uses_modes, thread_harness, needs_driver_model_check) = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            let Some(thread) = rt
                .threads
                .iter()
                .find(|thread| thread.execution_id == execution_id)
            else {
                return AcpReply::failure("unknown_thread");
            };
            let mut needs_check = false;
            if !thread.config_options.is_empty() {
                let Some(option) = thread.config_options.iter().find(|opt| opt.id == config_id)
                else {
                    return AcpReply::failure("model_rejected");
                };
                if !option.options.is_empty()
                    && !option.options.iter().any(|choice| choice.id == value)
                {
                    return AcpReply::failure("model_rejected");
                }
            } else if config_id == "model" {
                needs_check = true;
            }
            (
                thread.acp_session_id.clone(),
                thread.uses_modes,
                thread.harness.clone(),
                needs_check,
            )
        };
        if needs_driver_model_check
            && !self
                .with_driver(&thread_harness, |driver| driver.accept_model(value))
                .unwrap_or(false)
        {
            return AcpReply::failure("model_rejected");
        }
        if thread_harness == "claude-code"
            && config_id == "mode"
            && is_forbidden_claude_mode(value)
        {
            return AcpReply::failure("model_rejected");
        }
        if thread_harness == "agy"
            && config_id == "model"
            && is_third_party_agy_model_id(value)
            && self.harness_policy_for("agy").hide_third_party_agy_models
        {
            return AcpReply::failure("model_rejected");
        }
        let rpc_result = if config_id == "mode" && uses_modes {
            self.request(
                "session/set_mode",
                json!({
                    "sessionId": acp_session_id,
                    "modeId": value,
                }),
                Duration::from_secs(15),
            )
        } else {
            self.request(
                "session/set_config_option",
                json!({
                    "sessionId": acp_session_id,
                    "configId": config_id,
                    "value": value,
                }),
                Duration::from_secs(15),
            )
        };
        let rpc_value = match rpc_result {
            Ok(v) => v,
            Err(err) if err.reason == HOST_STATE_POISONED => {
                return AcpReply::failure(HOST_STATE_POISONED);
            }
            Err(_) => return AcpReply::failure("model_rejected"),
        };
        let raw_options = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            if config_id == "model" {
                rt.meta.model = value.to_string();
            }
            if let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            {
                if let Some(arr) = rpc_value.get("configOptions").and_then(Value::as_array) {
                    let parsed: Vec<ConfigOptionDto> = arr
                        .iter()
                        .take(16)
                        .filter_map(parse_config_option_dto)
                        .collect();
                    if !parsed.is_empty() {
                        thread.config_options = parsed;
                    }
                }
                for opt in &mut thread.config_options {
                    if opt.id == config_id {
                        opt.current_value = Some(value.to_string());
                    }
                }
                if config_id == "model" {
                    thread.selected_model = Some(value.to_string());
                    thread.selected_options.remove("model");
                } else {
                    thread
                        .selected_options
                        .insert(config_id.to_string(), value.to_string());
                }
                Some(thread.config_options.clone())
            } else {
                None
            }
        };
        let (updated_options, thread_status) = if let Some(opts) = raw_options {
            let normalized = self.normalize_options_for_harness(&thread_harness, &opts);
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            if let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            {
                thread.config_options = normalized.clone();
                (normalized, thread.status.clone())
            } else {
                (normalized, "waiting".to_string())
            }
        } else {
            (Vec::new(), "waiting".to_string())
        };
        self.emit_config_options(execution_id, &updated_options, &thread_status);
        self.persist_thread_index_row(execution_id);
        AcpReply::success(Some(execution_id.to_string()), &thread_harness, &thread_status)
    }

    pub fn context_status(&self, execution_id: Option<&str>) -> ContextStatusDto {
        if self.shared.is_poisoned() {
            return ContextStatusDto::absent(execution_id.unwrap_or(""));
        }
        let Ok(rt) = self.shared.lock_runtime() else {
            return ContextStatusDto::absent(execution_id.unwrap_or(""));
        };
        let target = match execution_id {
            Some(id) => rt.threads.iter().find(|thread| thread.execution_id == id),
            None => rt.threads.last(),
        };
        match target {
            Some(thread) => ContextStatusDto {
                execution_id: thread.execution_id.clone(),
                k5_attached: thread.k5_attached,
                capsule_id: if thread.k5_attached {
                    thread.k5_capsule_id.clone()
                } else {
                    None
                },
                handoff: rt.thread_handoff_summaries.get(&thread.execution_id).cloned(),
            },
            None => ContextStatusDto::absent(execution_id.unwrap_or("")),
        }
    }

    pub(in crate::acp) fn emit_config_options(
        &self,
        execution_id: &str,
        config_options: &[ConfigOptionDto],
        status: &str,
    ) {
        self.emit(json!({
            "executionId": execution_id,
            "kind": "config_options",
            "configOptions": config_options,
            "status": status,
        }));
    }
}
