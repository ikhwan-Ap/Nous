// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

#[cfg(test)]
use super::super::*;
use super::fixtures::{spawn_wp12_admission_server, write_mock_acp_harness_script};

#[test]
fn m10_package_license_and_startup_permission_policy_load() {
    assert_eq!(env!("CARGO_PKG_LICENSE"), "AGPL-3.0-only");

    let dir = tempfile::tempdir().expect("tempdir");
    let settings_path = dir.path().join("settings.json");
    let store = SettingsStore::new(settings_path);
    let mut persisted = GlobalSettings::default();
    persisted.permissions.workspace_auto_allow = false;
    persisted.permissions.ask_pathless_commands = false;
    persisted.permissions.ask_all_writes = true;
    store.save(&persisted).expect("save persisted settings");

    // Direct `AcpRuntime::new()` proof in an isolated child process (zero env races).
    let exe = std::env::current_exe().expect("current test exe");
    let child_out = Command::new(&exe)
        .args([
            "--exact",
            "acp::tests::acp_runtime_new_startup_policy_child_helper",
            "--nocapture",
        ])
        .env("NOUS_APP_DATA_DIR", dir.path())
        .env("NOUS_TEST_ACP_NEW_STARTUP_POLICY", "1")
        .env("PATH", "")
        .env("DBUS_SESSION_BUS_ADDRESS", "")
        .output()
        .expect("spawn AcpRuntime::new child helper");
    assert!(
        child_out.status.success(),
        "AcpRuntime::new startup policy load failed: {}",
        String::from_utf8_lossy(&child_out.stderr)
    );

    let index = ThreadIndexStore::new(dir.path().join("acp-thread-index.json"));
    let keychain = Arc::new(crate::keychain::InMemoryKeychain::new());
    let runtime = AcpRuntime::with_stores(store, index, keychain);

    // Startup hydration into `permissions.rs`.
    assert_eq!(
        runtime.permission_policy(),
        PermissionPolicy {
            auto_allow_workspace: false,
            ask_pathless_commands: false,
            ask_all_writes: true,
        }
    );

    // Live update via `settings_update_impl` updates `permissions.rs` and emits `permission_policy_changed`.
    let updated_view = crate::acp::commands::settings::settings_update_impl(
        &runtime,
        crate::settings_store::SettingsUpdateInput {
            permissions: Some(crate::settings_store::PermissionSettingsPatch {
                workspace_auto_allow: Some(true),
                ..Default::default()
            }),
            ..Default::default()
        },
    )
    .expect("settings_update_impl");
    assert!(updated_view.effective.permissions.workspace_auto_allow);
    assert!(runtime.permission_policy().auto_allow_workspace);

    let recorded = runtime.shared.recorded_for_test.lock().unwrap();
    assert!(recorded.iter().any(|ev| {
        ev["activity"] == "permission_policy_changed"
            && ev["reasonCode"] == "workspace_auto_allow_changed"
            && ev["decision"] == "allowed"
    }));
}

#[test]
fn acp_k2_dispatch_once_spawns_node_entry_with_keychain_active_source_and_zero_disk_secrets() {
    let dir = tempfile::tempdir().expect("tempdir");
    let settings_path = dir.path().join("settings.json");
    let store = SettingsStore::new(settings_path.clone());
    let index = ThreadIndexStore::new(dir.path().join("acp-thread-index.json"));
    let keychain = Arc::new(crate::keychain::InMemoryKeychain::new());
    let runtime = AcpRuntime::with_stores(store, index, keychain);

    let sentinel = "ZQX_97531_KJWPVBM";
    let st = crate::acp::commands::settings::secret_set_impl(&runtime, "jev", sentinel)
        .expect("secret_set_impl");
    assert_eq!(st.active_source, ActiveSource::Keychain);
    assert!(matches!(
        st.api_key,
        crate::settings_store::SecretSetting::LiteralRef { configured: true }
    ));

    // Configure `jev` endpoint & model via `settings_update_impl`.
    let mut jev_map = BTreeMap::new();
    jev_map.insert(
        "jev".to_string(),
        crate::settings_store::ProviderSettingsPatch {
            adapter: Some("jev".into()),
            endpoint: Some("https://jev.example/classify".into()),
            selected_model: Some("system-one".into()),
            ..Default::default()
        },
    );
    crate::acp::commands::settings::settings_update_impl(
        &runtime,
        crate::settings_store::SettingsUpdateInput {
            providers: jev_map,
            ..Default::default()
        },
    )
    .expect("update jev settings");

    let diag = crate::acp::commands::settings::diagnostics_snapshot_impl(&runtime, None)
        .expect("diagnostics");
    assert!(diag.keyring_available);
    assert_eq!(
        diag.providers
            .iter()
            .find(|p| p.provider == "jev")
            .map(|p| p.active_source),
        Some(ActiveSource::Keychain)
    );
    let diag_json = serde_json::to_string(&diag).unwrap();
    assert!(!diag_json.contains(sentinel));

    // Ensure `settings.json` on disk holds ZERO characters of `sentinel`.
    let disk_settings = std::fs::read_to_string(&settings_path).unwrap();
    assert!(!disk_settings.contains(sentinel));

    // Invoke real `node --import tsx architecture/src/scripts/k2-dispatch-once.ts`
    // (with invalid project flag `-bad` first -> exit 2, and valid project without DB URL -> exit 2,
    // proving `activeSource == keychain` round-trips through the spawned Node child without leaking `sentinel`!).
    let bad_reply =
        crate::acp::commands::settings::k2_dispatch_once_impl(&runtime, "-bad", None);
    assert_eq!(bad_reply.exit_code, 2);
    assert_eq!(bad_reply.reason.as_deref(), Some("invalid_args"));

    if std::env::var("NOUS_DATABASE_URL")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .is_none()
        && std::env::var("NOUS_WORKER_DATABASE_URL")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .is_none()
    {
        let reply =
            crate::acp::commands::settings::k2_dispatch_once_impl(&runtime, "nous", None);
        assert_eq!(reply.contract_version, "k2_dispatch_once/v1");
        assert!(!reply.ok);
        assert_eq!(reply.status, "rejected");
        assert_eq!(reply.reason.as_deref(), Some("missing_database_url"));
        assert_eq!(reply.active_source, ActiveSource::Keychain);
        assert_eq!(reply.exit_code, 2);
        let reply_json = serde_json::to_string(&reply).unwrap();
        assert!(!reply_json.contains(sentinel));
    }

    // Delete secret and verify `configured == false` + `activeSource == None`.
    let after_del =
        crate::acp::commands::settings::secret_delete_impl(&runtime, "jev").unwrap();
    assert_eq!(after_del.active_source, ActiveSource::None);
    assert!(matches!(
        after_del.api_key,
        crate::settings_store::SecretSetting::LiteralRef { configured: false }
    ));
}

#[cfg(unix)]
#[test]
fn finding1_logged_out_cli_with_keychain_secret_reports_keychain_across_status_set_diagnostics_and_ensure() {
    let dir = tempfile::tempdir().expect("tempdir");
    let ws = dir.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let admission = spawn_wp12_admission_server(dir.path());
    let mock_agy = write_mock_acp_harness_script(dir.path(), "mock-agy-f1", "agy_ok");
    let mock_cursor = write_mock_acp_harness_script(dir.path(), "mock-cursor-f1", "cursor_ok");

    let store = SettingsStore::new(dir.path().join("settings.json"));
    let mut initial = GlobalSettings::default();
    // Keep default `authMode = cli_login` (`OQ-5`) while pointing to existing binaries.
    assert_eq!(
        initial.providers["agy"].auth_mode,
        crate::settings_store::AuthMode::CliLogin
    );
    assert_eq!(
        initial.providers["cursor-agent"].auth_mode,
        crate::settings_store::AuthMode::CliLogin
    );
    initial.providers.get_mut("agy").unwrap().binary_path =
        mock_agy.to_string_lossy().into_owned();
    initial
        .providers
        .get_mut("cursor-agent")
        .unwrap()
        .binary_path = mock_cursor.to_string_lossy().into_owned();
    store.save(&initial).unwrap();

    let runtime = AcpRuntime::with_stores(
        store,
        ThreadIndexStore::new(dir.path().join("acp-thread-index.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );
    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.meta.harness = "agy".into();
        rt.meta.cwd = ws;
    }
    *runtime.shared.admission_endpoint_for_test.lock().unwrap() =
        Some(admission.endpoint_file.clone());
    {
        // Simulate logged-out native CLIs (`None` for agy default probe, `Some(false)` for cursor-agent status).
        let mut ov = runtime.shared.signed_in_overrides_for_test.lock().unwrap();
        ov.insert("agy".into(), None);
        ov.insert("cursor-agent".into(), Some(false));
    }

    // 1. `secret_set_impl` reports `ActiveSource::Keychain` (not `CliLogin`) while composite `signed_in` is `Some(true)`.
    let set_agy = crate::acp::commands::settings::secret_set_impl(
        &runtime,
        "agy",
        "AIzaFakeTestKey123456",
    )
    .expect("secret_set agy");
    assert_eq!(set_agy.active_source, ActiveSource::Keychain);
    assert_eq!(set_agy.signed_in, Some(true));

    let set_cursor = crate::acp::commands::settings::secret_set_impl(
        &runtime,
        "cursor-agent",
        "cur-fake-key-987654",
    )
    .expect("secret_set cursor-agent");
    assert_eq!(set_cursor.active_source, ActiveSource::Keychain);
    assert_eq!(set_cursor.signed_in, Some(true));

    // 2. `provider_status_impl` agrees on `ActiveSource::Keychain` + `signed_in == Some(true)`.
    let statuses =
        crate::acp::commands::settings::provider_status_impl(&runtime, None).unwrap();
    for id in ["agy", "cursor-agent"] {
        let row = statuses.iter().find(|r| r.provider == id).unwrap();
        assert_eq!(row.active_source, ActiveSource::Keychain, "{id} status");
        assert_eq!(row.signed_in, Some(true), "{id} composite readiness");
    }

    // 3. `diagnostics_snapshot_impl` agrees on `ActiveSource::Keychain` + `signed_in == Some(true)`.
    let diag =
        crate::acp::commands::settings::diagnostics_snapshot_impl(&runtime, None).unwrap();
    for id in ["agy", "cursor-agent"] {
        let row = diag.providers.iter().find(|r| r.provider == id).unwrap();
        assert_eq!(row.active_source, ActiveSource::Keychain, "{id} diagnostics");
        assert_eq!(row.signed_in, Some(true), "{id} diagnostics readiness");
    }

    // 4. `AcpRuntime::open` (`ensure()`) agrees on `ActiveSource::Keychain` for both `agy` and `cursor-agent`.
    let open_agy = runtime.open("sess.f1.agy");
    assert!(open_agy.ok, "{open_agy:?}");
    assert_eq!(
        runtime.shared.runtime.lock().unwrap().active_source,
        ActiveSource::Keychain
    );
    assert!(runtime
        .shared
        .recorded_for_test
        .lock()
        .unwrap()
        .iter()
        .any(|ev| ev["activity"] == "session_started"
            && ev["harness"] == "agy"
            && ev["activeSource"] == "keychain"));
    assert!(runtime.shutdown(Duration::from_secs(2)));

    assert!(runtime.select("cursor-agent").ok);
    let open_cur = runtime.open("sess.f1.cursor");
    assert!(open_cur.ok, "{open_cur:?}");
    assert_eq!(
        runtime.shared.runtime.lock().unwrap().active_source,
        ActiveSource::Keychain
    );
    assert!(runtime
        .shared
        .recorded_for_test
        .lock()
        .unwrap()
        .iter()
        .any(|ev| ev["activity"] == "session_started"
            && ev["harness"] == "cursor-agent"
            && ev["activeSource"] == "keychain"));
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn finding2_unrelated_project_patch_never_widens_live_policy_while_bound_project_overrides_take_effect() {
    let dir = tempfile::tempdir().expect("tempdir");
    let ws = dir.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let admission = spawn_wp12_admission_server(dir.path());
    let mock_cursor_fail =
        write_mock_acp_harness_script(dir.path(), "mock-cursor-f2", "fail_always");
    let mock_agy_ok = write_mock_acp_harness_script(dir.path(), "mock-agy-f2", "agy_ok");

    let store = SettingsStore::new(dir.path().join("settings.json"));
    let mut initial = GlobalSettings::default();
    initial.permissions.workspace_auto_allow = false;
    initial.providers.get_mut("agy").unwrap().binary_path =
        mock_agy_ok.to_string_lossy().into_owned();
    store.save(&initial).unwrap();

    let runtime = AcpRuntime::with_stores(
        store,
        ThreadIndexStore::new(dir.path().join("acp-thread-index.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );
    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.meta.harness = "cursor-agent".into();
        rt.meta.cwd = ws;
    }
    *runtime.shared.admission_endpoint_for_test.lock().unwrap() =
        Some(admission.endpoint_file.clone());
    {
        let mut ov = runtime.shared.signed_in_overrides_for_test.lock().unwrap();
        ov.insert("cursor-agent".into(), Some(true));
        ov.insert("agy".into(), Some(true));
    }
    assert_eq!(runtime.bound_project_id(), None);
    assert!(!runtime.permission_policy().auto_allow_workspace);

    // 1. Review repro: permissive override on unrelated `"other-proj"` MUST NOT widen live runtime policy
    // or emit live `permission_policy_changed` / `auto_fallback_changed` facts!
    let other_view = crate::acp::commands::settings::settings_update_impl(
        &runtime,
        crate::settings_store::SettingsUpdateInput {
            project_id: Some("other-proj".into()),
            permissions: Some(crate::settings_store::PermissionSettingsPatch {
                workspace_auto_allow: Some(true),
                ..Default::default()
            }),
            fallback: Some(crate::settings_store::FallbackSettingsPatch {
                auto_fallback_enabled: Some(false),
                ..Default::default()
            }),
            ..Default::default()
        },
    )
    .expect("other-proj update");
    assert!(other_view.effective.permissions.workspace_auto_allow);
    assert!(
        !runtime.permission_policy().auto_allow_workspace,
        "unrelated project override must never widen live PermissionPolicy"
    );
    assert!(runtime.shared.recorded_for_test.lock().unwrap().is_empty());

    // 2. Bind runtime to `"bound-proj"`; `"other-proj"` remains isolated, while `"bound-proj"` overrides
    // drive live PermissionPolicy, effective `auto_fallback_changed`, `harness_policy_for`, `ensure`, and `try_auto_fallback_turn`.
    runtime.bind_project_id(Some("bound-proj".into()));
    assert_eq!(runtime.bound_project_id().as_deref(), Some("bound-proj"));
    assert!(!runtime.permission_policy().auto_allow_workspace);

    let mut bound_providers = BTreeMap::new();
    bound_providers.insert(
        "cursor-agent".to_string(),
        crate::settings_store::ProviderSettingsPatch {
            binary_path: Some(mock_cursor_fail.to_string_lossy().into_owned()),
            ..Default::default()
        },
    );
    let bound_view = crate::acp::commands::settings::settings_update_impl(
        &runtime,
        crate::settings_store::SettingsUpdateInput {
            project_id: Some("bound-proj".into()),
            hide_third_party_agy_models: Some(true),
            providers: bound_providers,
            permissions: Some(crate::settings_store::PermissionSettingsPatch {
                workspace_auto_allow: Some(true),
                ..Default::default()
            }),
            fallback: Some(crate::settings_store::FallbackSettingsPatch {
                auto_fallback_enabled: Some(false),
                ..Default::default()
            }),
            ..Default::default()
        },
    )
    .expect("bound-proj update");
    assert!(bound_view.global.fallback.auto_fallback_enabled); // Global stayed true
    assert!(!bound_view.effective.fallback.auto_fallback_enabled); // Effective became false
    assert!(runtime.permission_policy().auto_allow_workspace);
    assert!(runtime.harness_policy_for("agy").hide_third_party_agy_models);
    assert!(runtime
        .shared
        .recorded_for_test
        .lock()
        .unwrap()
        .iter()
        .any(|ev| ev["activity"] == "permission_policy_changed"
            && ev["reasonCode"] == "auto_fallback_changed"
            && ev["decision"] == "denied"));

    // `ensure()` uses `"bound-proj"`'s `cursor-agent` `binary_path`, and `try_auto_fallback_turn`
    // honors `"bound-proj"`'s `auto_fallback_enabled == false` (emitting zero `fallback_replay_pending`).
    let opened = runtime.open("sess.f2.bound");
    assert!(opened.ok, "{opened:?}");
    let eid = opened.execution_id.unwrap();
    runtime.shared.emitted_for_test.lock().unwrap().clear();
    let turn = runtime.prompt(&eid, "project-scoped fallback off");
    assert!(!turn.ok);
    assert!(!runtime
        .shared
        .emitted_for_test
        .lock()
        .unwrap()
        .iter()
        .any(|e| e["kind"] == "fallback_replay_pending"));
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[test]
fn finding3_non_empty_invalid_binary_path_returns_none_without_path_fallback() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path_dir = dir.path().join("bin");
    std::fs::create_dir_all(&path_dir).unwrap();
    let path_agy = if cfg!(windows) {
        path_dir.join("agy.exe")
    } else {
        path_dir.join("agy")
    };
    std::fs::write(&path_agy, b"#!/bin/sh\nexit 0\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path_agy, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let search_path = path_dir.to_string_lossy().into_owned();

    let store = SettingsStore::new(dir.path().join("settings.json"));
    let runtime = AcpRuntime::with_stores(
        store,
        ThreadIndexStore::new(dir.path().join("acp-thread-index.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );

    // Empty `binary_path` resolves from `PATH`.
    let default_agy = ProviderSettings::default_for("agy");
    assert_eq!(
        runtime.resolve_provider_binary_with_path("agy", Some(&default_agy), Some(&search_path)),
        Some(path_agy)
    );

    // Non-empty `binary_path` pointing to a missing file MUST return `None` (no `PATH` fallback),
    // matching `build_harness_spawn_spec` / `ensure()` failing closed with `harness_missing`.
    let missing = dir
        .path()
        .join("nonexistent-agy")
        .to_string_lossy()
        .into_owned();
    let mut bad_agy = ProviderSettings::default_for("agy");
    bad_agy.binary_path = missing.clone();
    assert_eq!(
        runtime.resolve_provider_binary_with_path("agy", Some(&bad_agy), Some(&search_path)),
        None
    );

    let mut providers = BTreeMap::new();
    providers.insert(
        "agy".to_string(),
        crate::settings_store::ProviderSettingsPatch {
            binary_path: Some(missing),
            ..Default::default()
        },
    );
    crate::acp::commands::settings::settings_update_impl(
        &runtime,
        crate::settings_store::SettingsUpdateInput {
            providers,
            ..Default::default()
        },
    )
    .unwrap();

    let statuses =
        crate::acp::commands::settings::provider_status_impl(&runtime, None).unwrap();
    let agy_status = statuses.iter().find(|r| r.provider == "agy").unwrap();
    assert!(!agy_status.installed);
    assert!(!agy_status.fallback_eligible);

    assert!(runtime.select("agy").ok);
    assert_eq!(runtime.ensure().unwrap_err(), "harness_missing");
}

#[test]
fn secret_mutation_clears_observed_auth_for_stopped_non_active_harness() {
    let dir = tempfile::tempdir().expect("tempdir");
    let dummy_agy = dir.path().join("mock-agy-bin");
    std::fs::write(&dummy_agy, b"#!/bin/sh\nexit 0\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dummy_agy, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    let store = SettingsStore::new(dir.path().join("settings.json"));
    let mut initial = GlobalSettings::default();
    initial.providers.get_mut("agy").unwrap().binary_path =
        dummy_agy.to_string_lossy().into_owned();
    store.save(&initial).unwrap();

    let runtime = AcpRuntime::with_stores(
        store,
        ThreadIndexStore::new(dir.path().join("acp-thread-index.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );
    {
        // Active harness is cursor-agent (stopped); agy is non-active and stopped,
        // with a cached observed_auth entry from an earlier session.
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.meta.harness = "cursor-agent".into();
        rt.meta.ready = false;
        rt.observed_auth.insert("agy".into(), true);
        rt.observed_auth.insert("cursor-agent".into(), true);
    }
    runtime
        .shared
        .signed_in_overrides_for_test
        .lock()
        .unwrap()
        .insert("agy".into(), None);

    let before =
        crate::acp::commands::settings::provider_status_impl(&runtime, None).unwrap();
    assert_eq!(
        before.iter().find(|r| r.provider == "agy").unwrap().signed_in,
        Some(true),
        "cached observed_auth should be visible before mutation"
    );

    // Deleting agy's credential clears cached observed_auth for agy without touching cursor-agent.
    let after_delete =
        crate::acp::commands::settings::secret_delete_impl(&runtime, "agy").unwrap();
    assert_eq!(after_delete.signed_in, None);
    {
        let rt = runtime.shared.runtime.lock().unwrap();
        assert!(!rt.observed_auth.contains_key("agy"));
        assert_eq!(rt.observed_auth.get("cursor-agent"), Some(&true));
    }

    // Setting agy's credential also clears stale observed_auth (e.g. prior auth_required = false).
    runtime
        .shared
        .runtime
        .lock()
        .unwrap()
        .observed_auth
        .insert("agy".into(), false);
    let after_set = crate::acp::commands::settings::secret_set_impl(
        &runtime,
        "agy",
        "test-secret-for-clear-observed-auth",
    )
    .unwrap();
    assert_eq!(after_set.signed_in, Some(true));
    {
        let rt = runtime.shared.runtime.lock().unwrap();
        assert!(!rt.observed_auth.contains_key("agy"));
        assert_eq!(rt.observed_auth.get("cursor-agent"), Some(&true));
    }
}
