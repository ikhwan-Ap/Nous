// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

#[cfg(test)]
use super::super::*;

fn isolated_poison_runtime() -> (tempfile::TempDir, Arc<AcpRuntime>) {
    let dir = tempfile::tempdir().expect("tempdir");
    let store = SettingsStore::new(dir.path().join("settings.json"));
    let index = ThreadIndexStore::new(dir.path().join("acp-thread-index.json"));
    let keychain = Arc::new(crate::keychain::InMemoryKeychain::new());
    let runtime = AcpRuntime::with_stores(store, index, keychain);
    (dir, runtime)
}

fn assert_poisoned_reply(reply: AcpReply) {
    assert!(!reply.ok);
    assert_eq!(reply.reason.as_deref(), Some(HOST_STATE_POISONED));
}

fn inject_runtime_poison(runtime: &Arc<AcpRuntime>, label: &str) {
    let poison_target = Arc::clone(runtime);
    let label = label.to_string();
    let handle = std::thread::spawn(move || {
        let _guard = poison_target.shared.runtime.lock().expect("runtime");
        panic!("inject runtime poison: {label}");
    });
    let _ = handle.join();
}

fn inject_policy_poison(runtime: &Arc<AcpRuntime>) {
    let poison_target = Arc::clone(runtime);
    let handle = std::thread::spawn(move || {
        let _guard = poison_target.shared.policy.lock().expect("policy");
        panic!("inject policy poison");
    });
    let _ = handle.join();
}

fn inject_stderr_poison(runtime: &Arc<AcpRuntime>) {
    let poison_target = Arc::clone(runtime);
    let handle = std::thread::spawn(move || {
        let _guard = poison_target.shared.stderr.lock().expect("stderr");
        panic!("inject stderr poison");
    });
    let _ = handle.join();
}

fn setup_poison_settings_runtime() -> (tempfile::TempDir, Arc<AcpRuntime>, std::path::PathBuf) {
    let dir = tempfile::tempdir().expect("tempdir");
    let settings_path = dir.path().join("settings.json");
    let store = SettingsStore::new(settings_path.clone());
    let index = ThreadIndexStore::new(dir.path().join("acp-thread-index.json"));
    let keychain = Arc::new(crate::keychain::InMemoryKeychain::new());
    let runtime = AcpRuntime::with_stores(store, index, keychain);
    crate::acp::commands::settings::settings_update_impl(
        &runtime,
        crate::settings_store::SettingsUpdateInput {
            project_id: Some("proj-1".into()),
            hide_third_party_agy_models: Some(true),
            ..Default::default()
        },
    )
    .expect("project override");
    crate::acp::commands::settings::secret_set_impl(&runtime, "jev", "jev-existing-secret-12345678")
        .expect("seed jev secret");
    (dir, runtime, settings_path)
}

fn assert_k2_rejected_poisoned(reply: crate::acp::commands::settings::K2DispatchOnceReplyDto) {
    assert!(!reply.ok);
    assert_eq!(reply.status, "rejected");
    assert_eq!(reply.reason.as_deref(), Some(HOST_STATE_POISONED));
    assert_eq!(reply.active_source, ActiveSource::None);
    assert_eq!(reply.exit_code, 1);
    assert!(reply.capsule_id.is_none());
}

fn push_cross_lock_thread(runtime: &Arc<AcpRuntime>, execution_id: &str, cwd: &Path) {
    let mut rt = runtime.shared.runtime.lock().expect("runtime");
    rt.meta.session_token = "orig.tok".into();
    rt.meta.project_id = Some("orig-proj".into());
    rt.meta.cwd = cwd.to_path_buf();
    rt.meta.harness = "cursor-agent".into();
    rt.meta.models = vec![ModelChoice {
        id: "gpt-5".into(),
        label: "GPT-5".into(),
    }];
    rt.threads.push(Thread {
        execution_id: execution_id.into(),
        prior_execution_id: None,
        pending_continuity_handoff: None,
        acp_session_id: "sess-cross".into(),
        harness: "cursor-agent".into(),
        title: "cross-lock".into(),
        status: "waiting".into(),
        messages: Vec::new(),
        tools: Vec::new(),
        plan: Vec::new(),
        files: Vec::new(),
        opened_files: Vec::new(),
        edited_files: Vec::new(),
        base_sha: None,
        head_sha: None,
        thinking_active: false,
        thinking_ms: 0,
        thinking_started_at: None,
        config_options: Vec::new(),
        selected_model: None,
        selected_options: BTreeMap::new(),
        turn_index: 0,
        uses_modes: false,
        first_prompt_dispatched: false,
        k5_attached: true,
        k5_capsule_id: Some("capsule-cross".into()),
        usage: String::new(),
        agent_bytes: 0,
        pending_stop_reason: None,
        queued_prompts: 0,
        unconsumed_user_prompt: None,
        consumed_prompt_message_id: None,
        active_prompt_rpc_id: None,
        watchdog_tripped: false,
        loading_session: false,
    });
}

#[test]
fn poisoned_runtime_mutex_fails_closed_without_panicking() {
    let (_dir, runtime) = isolated_poison_runtime();
    let poison_target = Arc::clone(&runtime);
    let handle = std::thread::spawn(move || {
        let _guard = poison_target.shared.runtime.lock().expect("runtime");
        panic!("inject runtime poison");
    });
    let _ = handle.join();

    assert!(runtime.is_state_poisoned());

    assert_poisoned_reply(runtime.status());
    assert_poisoned_reply(runtime.open("sess.poison.1"));
    assert_poisoned_reply(runtime.prompt("exec.poison.1", "hello"));
    assert_poisoned_reply(runtime.interrupt("exec.poison.1"));
    assert_poisoned_reply(runtime.resume("exec.poison.1"));
    assert_poisoned_reply(runtime.continue_thread(
        "exec.poison.1",
        "agy",
        Some("sess.poison.1"),
    ));
    assert_poisoned_reply(runtime.select("agy"));
    assert_poisoned_reply(runtime.set_model("default"));
    assert_poisoned_reply(runtime.set_option("exec.poison.1", "model", "auto"));
    assert_poisoned_reply(runtime.respond_permission("req.1", "allow", false));
    assert_poisoned_reply(runtime.respond_fallback_replay("req.1", true));
    assert_poisoned_reply(crate::acp::commands::git_inspector::record_git_sha_impl(
        &runtime,
        "exec.poison.1",
    ));

    assert!(matches!(
        runtime.bootstrap_session("sess.poison.1"),
        Err(crate::contract::Refusal::HostUnavailable)
    ));
    assert!(runtime.threads().is_empty());
    assert!(runtime.list_resumable().is_empty());
    assert!(!runtime.context_status(Some("exec.poison.1")).k5_attached);
    assert!(runtime.model_state().options.is_empty());
    assert!(!runtime.is_child_running());
    assert!(!runtime.shutdown(Duration::from_millis(50)));
    assert!(!runtime.on_line(
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}"
    ));
    runtime.handle_permission_request(json!(1), &json!({"sessionId": "s1"}));
}

#[test]
fn poisoned_policy_mutex_falls_back_to_strict_policy_and_blocks_mutations() {
    let (_dir, runtime) = isolated_poison_runtime();
    let poison_target = Arc::clone(&runtime);
    let handle = std::thread::spawn(move || {
        let _guard = poison_target.shared.policy.lock().expect("policy");
        panic!("inject policy poison");
    });
    let _ = handle.join();

    assert!(runtime.is_state_poisoned());

    let policy = runtime.permission_policy();
    assert_eq!(policy, PermissionPolicy::fail_closed());
    assert!(!policy.auto_allow_workspace);
    assert!(policy.ask_pathless_commands);
    assert!(policy.ask_all_writes);

    assert_eq!(
        runtime.try_update_permission_policy(true, false, Some(false)),
        Err(HOST_STATE_POISONED)
    );
    assert_eq!(
        runtime.update_permission_policy(true, false, Some(false)),
        PermissionPolicy::fail_closed()
    );
    assert!(runtime
        .shared
        .recorded_for_test
        .lock()
        .expect("recorded")
        .is_empty());

    assert_poisoned_reply(runtime.respond_permission("req.1", "allow", false));
    assert_poisoned_reply(runtime.respond_fallback_replay("req.1", true));
    assert_poisoned_reply(runtime.status());
    assert!(runtime.pending_permissions(None).is_empty());
    assert!(matches!(
        crate::acp::commands::settings::diagnostics_snapshot_impl(&runtime, None),
        Err(crate::contract::Refusal::HostUnavailable)
    ));
}

#[test]
fn poisoned_stdin_mutex_fails_closed_without_panicking() {
    let (_dir, runtime) = isolated_poison_runtime();
    let poison_target = Arc::clone(&runtime);
    let handle = std::thread::spawn(move || {
        let _guard = poison_target.shared.stdin.lock().expect("stdin");
        panic!("inject stdin poison");
    });
    let _ = handle.join();

    assert!(runtime.is_state_poisoned());
    assert_eq!(runtime.write_line("{}"), Err(HOST_STATE_POISONED));
    assert_poisoned_reply(runtime.status());
    assert_poisoned_reply(runtime.interrupt("exec.poison.stdin"));
}

#[test]
fn poisoned_settings_and_k2_commands_refuse_without_mutation_or_spawn() {
    let (_dir, runtime, settings_path) = setup_poison_settings_runtime();
    let settings_before = std::fs::read_to_string(&settings_path).expect("settings snapshot");

    inject_runtime_poison(&runtime, "settings-k2");
    assert!(runtime.is_state_poisoned());

    assert_k2_rejected_poisoned(crate::acp::commands::settings::k2_dispatch_once_impl(
        &runtime, "proj-1", None,
    ));
    assert!(matches!(
        crate::acp::commands::settings::settings_get_impl(&runtime, None),
        Err(crate::contract::Refusal::HostUnavailable)
    ));
    assert!(matches!(
        crate::acp::commands::settings::provider_status_impl(&runtime, None),
        Err(crate::contract::Refusal::HostUnavailable)
    ));
    assert!(matches!(
        crate::acp::commands::settings::settings_update_impl(
            &runtime,
            crate::settings_store::SettingsUpdateInput::default()
        ),
        Err(crate::contract::Refusal::HostUnavailable)
    ));
    assert!(matches!(
        crate::acp::commands::settings::secret_set_impl(
            &runtime,
            "cursor-agent",
            "cursor-test-must-not-write-123456"
        ),
        Err(crate::contract::Refusal::HostUnavailable)
    ));
    assert!(runtime.keychain().get("cursor-agent").expect("get").is_none());
    assert_eq!(
        std::fs::read_to_string(&settings_path).expect("settings after set"),
        settings_before
    );
    assert!(matches!(
        crate::acp::commands::settings::secret_delete_impl(&runtime, "jev"),
        Err(crate::contract::Refusal::HostUnavailable)
    ));
    assert!(runtime
        .keychain()
        .get("jev")
        .expect("jev still present")
        .is_some());
    assert_eq!(
        std::fs::read_to_string(&settings_path).expect("settings after delete"),
        settings_before
    );

    let (_dir2, runtime2, _) = setup_poison_settings_runtime();
    inject_policy_poison(&runtime2);
    assert!(runtime2.is_state_poisoned());
    assert_k2_rejected_poisoned(crate::acp::commands::settings::k2_dispatch_once_impl(
        &runtime2, "proj-1", None,
    ));
}

#[test]
fn poisoned_harness_policy_and_catalog_fail_closed() {
    let dir = tempfile::tempdir().expect("tempdir");
    let store = SettingsStore::new(dir.path().join("settings.json"));
    let index = ThreadIndexStore::new(dir.path().join("acp-thread-index.json"));
    let keychain = Arc::new(crate::keychain::InMemoryKeychain::new());
    let runtime = AcpRuntime::with_stores(store, index, keychain);
    crate::acp::commands::settings::settings_update_impl(
        &runtime,
        crate::settings_store::SettingsUpdateInput {
            hide_third_party_agy_models: Some(false),
            use_os_keychain: Some(true),
            ..Default::default()
        },
    )
    .expect("permissive global settings");

    inject_runtime_poison(&runtime, "harness-catalog");
    assert!(runtime.is_state_poisoned());

    let policy = runtime.harness_policy_for("agy");
    assert_eq!(policy, HarnessPolicy::fail_closed());
    assert!(policy.hide_third_party_agy_models);
    assert!(!policy.use_os_keychain);
    assert_eq!(policy.auth_mode, crate::settings_store::AuthMode::default());
    assert!(runtime.catalog().is_empty());
    let global = runtime.settings_store().load().expect("load");
    assert!(runtime
        .harness_readiness_entries(&global, None)
        .is_empty());
}

#[test]
fn poisoned_cross_lock_and_stderr_fail_closed() {
    let repo = tempfile::tempdir().expect("repo");
    std::fs::write(repo.path().join("README.md"), "# cross-lock\n").expect("readme");
    let (_scratch, runtime, _) = setup_poison_settings_runtime();
    push_cross_lock_thread(&runtime, "exec-cross", repo.path());

    inject_policy_poison(&runtime);
    assert!(runtime.is_state_poisoned());

    assert!(matches!(
        crate::acp::commands::git_inspector::git_snapshot_impl(&runtime, "exec-cross"),
        Err(crate::contract::Refusal::HostUnavailable)
    ));
    assert!(matches!(
        crate::acp::commands::git_inspector::file_diff_impl(
            &runtime,
            "exec-cross",
            "README.md"
        ),
        Err(crate::contract::Refusal::HostUnavailable)
    ));
    assert_poisoned_reply(crate::acp::commands::git_inspector::record_git_sha_impl(
        &runtime, "exec-cross",
    ));

    assert!(!runtime.bind_session_token("new.tok"));
    assert_eq!(
        runtime.shared.runtime.lock().expect("rt").meta.session_token,
        "orig.tok"
    );
    runtime.bind_project_id(Some("new-proj".into()));
    assert_eq!(
        runtime.shared.runtime.lock().expect("rt").meta.project_id,
        Some("orig-proj".into())
    );

    assert!(runtime.threads().is_empty());
    assert!(runtime.list_resumable().is_empty());
    assert!(runtime.model_state().options.is_empty());
    assert!(!runtime.context_status(Some("exec-cross")).k5_attached);
    assert!(runtime.session_token().is_empty());
    assert!(runtime.bound_project_id().is_none());
    assert!(runtime.workspace_cwd().as_os_str().is_empty());
    assert!(runtime.active_harness_name().is_empty());

    let (_dir, runtime_stderr, _) = setup_poison_settings_runtime();
    inject_stderr_poison(&runtime_stderr);
    assert!(runtime_stderr.is_state_poisoned());
    assert_poisoned_reply(runtime_stderr.status());
    assert_eq!(
        runtime_stderr.permission_policy(),
        PermissionPolicy::fail_closed()
    );
    assert_eq!(
        runtime_stderr.harness_policy_for("agy"),
        HarnessPolicy::fail_closed()
    );
    assert!(runtime_stderr.stderr_excerpt().is_empty());
    let k2 = crate::acp::commands::settings::k2_dispatch_once_impl(
        &runtime_stderr,
        "proj-1",
        None,
    );
    assert_eq!(k2.reason.as_deref(), Some(HOST_STATE_POISONED));
}
