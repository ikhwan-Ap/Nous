// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! US-16 unit and subprocess tests:
//! - Workspace folder (`cwd`) validation, persistence, env override precedence,
//!   running/loading thread refusal, idle child stop, and `acp_list_resumable`
//!   digest refresh.
//! - Cross-platform ACP CLI discovery (`PATH` per-entry fallthrough, absolute
//!   entries only, Windows `PATHEXT`, known install directories).
//! - Bounded, cached `--version` probe (hung child killed within timeout, stdin
//!   null, 256-byte cap, per-path in-memory cache).
//! - Process-group child reap killing grandchildren on Unix (`SIGTERM` and
//!   `SIGKILL` escalation) and absolute System32 `taskkill.exe` path on Windows.

#[cfg(test)]
use super::super::*;
use super::super::cli_discovery::{
    parse_sanitized_version_line, resolve_binary_with, CandidateFileInfo, DiscoveryPlatform,
    VERSION_PROBE_MAX_BYTES, VERSION_PROBE_TIMEOUT,
};
use super::super::process_tree::windows_taskkill_path_from_env;
use super::super::workspace_cwd::{
    classify_canonical_workspace_path, validate_workspace_cwd, validate_workspace_cwd_with_home,
    WorkspaceCwdDto, WorkspaceCwdError, WorkspaceCwdSource, WorkspaceOs, WORKSPACE_CWD_ENV_VAR,
};
use crate::settings_store::{SettingProvenance, SettingsUpdateInput};
use std::collections::HashMap as StdHashMap;
use std::time::Duration;
#[cfg(unix)]
use std::time::Instant;

#[cfg(unix)]
fn write_executable_script(dir: &Path, name: &str, body: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = dir.join(name);
    std::fs::write(&path, body).expect("write script");
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("chmod 755");
    path
}

#[cfg(unix)]
fn pid_is_alive(raw_pid: u32) -> bool {
    unsafe extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    let Ok(pid) = i32::try_from(raw_pid) else {
        return false;
    };
    if pid <= 1 {
        return false;
    }
    // SAFETY: Signal `0` performs a read-only existence check without sending a signal.
    let rc = unsafe { kill(pid, 0) };
    if rc == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() != Some(3) /* ESRCH */
}

#[cfg(unix)]
fn wait_until_pid_gone(raw_pid: u32, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if !pid_is_alive(raw_pid) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    !pid_is_alive(raw_pid)
}

#[cfg(unix)]
fn wait_for_pid_file(path: &Path, timeout: Duration) -> Option<u32> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Ok(raw) = std::fs::read_to_string(path)
            && let Ok(pid) = raw.trim().parse::<u32>()
                && pid > 1 {
                    return Some(pid);
                }
        std::thread::sleep(Duration::from_millis(15));
    }
    None
}

fn make_idle_thread(execution_id: &str, status: &str, loading_session: bool) -> Thread {
    Thread {
        execution_id: execution_id.into(),
        prior_execution_id: None,
        pending_continuity_handoff: None,
        acp_session_id: format!("sess-{execution_id}"),
        harness: "cursor-agent".into(),
        title: "Test thread".into(),
        status: status.into(),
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
        selected_options: Default::default(),
        turn_index: 0,
        uses_modes: false,
        first_prompt_dispatched: false,
        k5_attached: false,
        k5_capsule_id: None,
        usage: String::new(),
        agent_bytes: 0,
        pending_stop_reason: None,
        queued_prompts: 0,
        unconsumed_user_prompt: None,
        consumed_prompt_message_id: None,
        active_prompt_rpc_id: None,
        watchdog_tripped: false,
        loading_session,
    }
}

#[test]
fn workspace_cwd_commands_are_auto_registered_in_tauri_manifest() {
    assert!(crate::acp::commands::is_registered("acp_get_workspace_cwd"));
    assert!(crate::acp::commands::is_registered("acp_set_workspace_cwd"));
}

#[test]
fn workspace_cwd_validation_rejects_missing_relative_root_file_home_and_sensitive_dirs() {
    let dir = tempfile::tempdir().expect("tempdir");
    let fake_home = dir.path().join("fake-home");
    let valid_proj = fake_home.join("projects").join("my-repo");
    let dot_ssh = fake_home.join(".ssh");
    let dot_git = valid_proj.join(".git");
    std::fs::create_dir_all(&valid_proj).unwrap();
    std::fs::create_dir_all(&dot_ssh).unwrap();
    std::fs::create_dir_all(&dot_git).unwrap();
    let regular_file = valid_proj.join("README.md");
    std::fs::write(&regular_file, b"hello").unwrap();

    // Valid directory under home succeeds and returns canonical path.
    let canon_proj =
        validate_workspace_cwd_with_home(&valid_proj.to_string_lossy(), Some(&fake_home))
            .expect("valid project dir should be accepted");
    assert_eq!(
        canon_proj,
        super::super::workspace_cwd::strip_windows_verbatim_prefix(
            std::fs::canonicalize(&valid_proj).unwrap()
        )
    );

    // Empty / control chars / UNC rejected as invalid_path.
    assert_eq!(
        validate_workspace_cwd_with_home("", Some(&fake_home)),
        Err(WorkspaceCwdError::InvalidPath)
    );
    assert_eq!(
        validate_workspace_cwd_with_home("   ", Some(&fake_home)),
        Err(WorkspaceCwdError::InvalidPath)
    );
    assert_eq!(
        validate_workspace_cwd_with_home("/tmp/bad\0path", Some(&fake_home)),
        Err(WorkspaceCwdError::InvalidPath)
    );
    assert_eq!(
        validate_workspace_cwd_with_home(r"\\server\share\repo", Some(&fake_home)),
        Err(WorkspaceCwdError::InvalidPath)
    );

    // Relative paths rejected.
    for rel in [".", "..", "relative/dir", "./repo", "~/projects/my-repo"] {
        assert_eq!(
            validate_workspace_cwd_with_home(rel, Some(&fake_home)),
            Err(WorkspaceCwdError::RelativePath),
            "expected relative rejection for {rel:?}"
        );
    }

    // Missing directory rejected.
    let missing = dir.path().join("does-not-exist-us16");
    assert_eq!(
        validate_workspace_cwd_with_home(&missing.to_string_lossy(), Some(&fake_home)),
        Err(WorkspaceCwdError::NotFound)
    );

    // Regular file rejected.
    assert_eq!(
        validate_workspace_cwd_with_home(&regular_file.to_string_lossy(), Some(&fake_home)),
        Err(WorkspaceCwdError::NotADirectory)
    );

    // Home directory itself rejected.
    assert_eq!(
        validate_workspace_cwd_with_home(&fake_home.to_string_lossy(), Some(&fake_home)),
        Err(WorkspaceCwdError::HomeDirectory)
    );

    // Sensitive credential & `.git` directories rejected.
    assert_eq!(
        validate_workspace_cwd_with_home(&dot_ssh.to_string_lossy(), Some(&fake_home)),
        Err(WorkspaceCwdError::SensitiveDirectory)
    );
    assert_eq!(
        validate_workspace_cwd_with_home(&dot_git.to_string_lossy(), Some(&fake_home)),
        Err(WorkspaceCwdError::SensitiveDirectory)
    );

    // Cross-platform classifier covers Linux, macOS, and Windows roots and system dirs on every OS.
    assert_eq!(
        classify_canonical_workspace_path("/", WorkspaceOs::Linux, Some("/home/alice")),
        Err(WorkspaceCwdError::FilesystemRoot)
    );
    assert_eq!(
        classify_canonical_workspace_path("/", WorkspaceOs::MacOs, Some("/Users/alice")),
        Err(WorkspaceCwdError::FilesystemRoot)
    );
    assert_eq!(
        classify_canonical_workspace_path(r"C:\", WorkspaceOs::Windows, Some(r"C:\Users\alice")),
        Err(WorkspaceCwdError::FilesystemRoot)
    );
    assert_eq!(
        classify_canonical_workspace_path("/home/alice", WorkspaceOs::Linux, Some("/home/alice")),
        Err(WorkspaceCwdError::HomeDirectory)
    );
    assert_eq!(
        classify_canonical_workspace_path(
            r"C:\Users\Alice",
            WorkspaceOs::Windows,
            Some(r"C:\Users\alice")
        ),
        Err(WorkspaceCwdError::HomeDirectory)
    );
    for unix_bad in [
        "/etc",
        "/etc/ssh",
        "/proc",
        "/sys",
        "/dev",
        "/usr",
        "/usr/bin",
        "/root",
        "/home",
        "/tmp",
        "/home/alice/.ssh",
        "/home/alice/.gnupg",
    ] {
        assert_eq!(
            classify_canonical_workspace_path(unix_bad, WorkspaceOs::Linux, Some("/home/alice")),
            Err(WorkspaceCwdError::SensitiveDirectory),
            "expected Linux sensitive rejection for {unix_bad}"
        );
    }
    // Minor 1: `~/library`, `/library`, `/system`, `/applications` are ordinary directories on Linux,
    // while macOS protects `~/Library`, `/System`, `/Library`, and `/Applications`.
    for linux_ok in [
        "/home/alice/library",
        "/home/alice/library/my-repo",
        "/library/my-repo",
        "/system/my-repo",
        "/applications/my-repo",
    ] {
        assert_eq!(
            classify_canonical_workspace_path(linux_ok, WorkspaceOs::Linux, Some("/home/alice")),
            Ok(()),
            "expected Linux to allow non-macOS path {linux_ok}"
        );
    }
    for macos_bad in [
        "/Users/alice/Library",
        "/Users/alice/Library/Keychains",
        "/System",
        "/System/Library",
        "/Library",
        "/Library/Preferences",
        "/Applications",
        "/Applications/Example.app",
    ] {
        assert_eq!(
            classify_canonical_workspace_path(macos_bad, WorkspaceOs::MacOs, Some("/Users/alice")),
            Err(WorkspaceCwdError::SensitiveDirectory),
            "expected macOS sensitive rejection for {macos_bad}"
        );
    }
    // Minor 2: uncollapsed `.` and `..` traversal segments always fail closed as InvalidPath.
    assert_eq!(
        classify_canonical_workspace_path(
            "/home/alice/repo/../../../etc/missing",
            WorkspaceOs::Linux,
            Some("/home/alice")
        ),
        Err(WorkspaceCwdError::InvalidPath)
    );
    assert_eq!(
        classify_canonical_workspace_path(
            "/home/alice/./repo",
            WorkspaceOs::Linux,
            Some("/home/alice")
        ),
        Err(WorkspaceCwdError::InvalidPath)
    );
    assert_eq!(
        classify_canonical_workspace_path(
            r"C:\Users\alice\..\..\Windows\missing",
            WorkspaceOs::Windows,
            Some(r"C:\Users\alice")
        ),
        Err(WorkspaceCwdError::InvalidPath)
    );
    for win_bad in [
        r"C:\Windows",
        r"C:\Windows\System32",
        r"C:\Program Files",
        r"C:\Program Files (x86)\Vendor",
        r"C:\ProgramData",
        r"C:\Users",
        r"C:\Users\alice\.ssh",
    ] {
        assert_eq!(
            classify_canonical_workspace_path(
                win_bad,
                WorkspaceOs::Windows,
                Some(r"C:\Users\alice")
            ),
            Err(WorkspaceCwdError::SensitiveDirectory),
            "expected Windows sensitive rejection for {win_bad}"
        );
    }
    assert_eq!(
        classify_canonical_workspace_path(
            "/home/alice/code/app",
            WorkspaceOs::Linux,
            Some("/home/alice")
        ),
        Ok(())
    );
    assert_eq!(
        classify_canonical_workspace_path(
            r"C:\Users\alice\code\app",
            WorkspaceOs::Windows,
            Some(r"C:\Users\alice")
        ),
        Ok(())
    );
    // Windows tempdir under AppData\Local\Temp\<subdir> must stay allowed for tests.
    assert_eq!(
        classify_canonical_workspace_path(
            r"C:\Users\alice\AppData\Local\Temp\.tmp1234\repo",
            WorkspaceOs::Windows,
            Some(r"C:\Users\alice")
        ),
        Ok(())
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;

        // Live filesystem root and sensitive dirs on Unix.
        assert_eq!(validate_workspace_cwd("/"), Err(WorkspaceCwdError::FilesystemRoot));
        if Path::new("/etc").is_dir() {
            assert_eq!(
                validate_workspace_cwd("/etc"),
                Err(WorkspaceCwdError::SensitiveDirectory)
            );
            let link_to_etc = dir.path().join("link-to-etc");
            symlink("/etc", &link_to_etc).expect("symlink to /etc");
            assert_eq!(
                validate_workspace_cwd(&link_to_etc.to_string_lossy()),
                Err(WorkspaceCwdError::SensitiveDirectory)
            );
        }

        let link_to_root = dir.path().join("link-to-root");
        symlink("/", &link_to_root).expect("symlink to /");
        assert_eq!(
            validate_workspace_cwd(&link_to_root.to_string_lossy()),
            Err(WorkspaceCwdError::FilesystemRoot)
        );

        let link_to_home = dir.path().join("link-to-home");
        symlink(&fake_home, &link_to_home).expect("symlink to fake home");
        assert_eq!(
            validate_workspace_cwd_with_home(
                &link_to_home.to_string_lossy(),
                Some(&fake_home)
            ),
            Err(WorkspaceCwdError::HomeDirectory)
        );

        // Symlink to a valid project directory is accepted and canonicalized to its target.
        let link_to_valid = dir.path().join("link-to-repo");
        symlink(&valid_proj, &link_to_valid).expect("symlink to valid repo");
        let resolved = validate_workspace_cwd_with_home(
            &link_to_valid.to_string_lossy(),
            Some(&fake_home),
        )
        .expect("symlink to valid dir should resolve");
        assert_eq!(resolved, canon_proj);
    }
}

#[test]
fn acp_set_workspace_cwd_persists_stops_idle_child_refreshes_resumable_and_refuses_running() {
    let dir = tempfile::tempdir().expect("tempdir");
    let ws_a = dir.path().join("repo-alpha");
    let ws_b = dir.path().join("repo-beta");
    let a_file = dir.path().join("not-a-dir.txt");
    std::fs::create_dir_all(&ws_a).unwrap();
    std::fs::create_dir_all(&ws_b).unwrap();
    std::fs::write(&a_file, b"file").unwrap();

    let canon_a = validate_workspace_cwd(&ws_a.to_string_lossy())
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let canon_b = validate_workspace_cwd(&ws_b.to_string_lossy())
        .unwrap()
        .to_string_lossy()
        .into_owned();

    let settings_path = dir.path().join("settings.json");
    let index_path = dir.path().join("acp-thread-index.json");
    let store = SettingsStore::new(settings_path.clone());
    let index = ThreadIndexStore::new(index_path.clone());

    // Pre-populate resumable rows for ws_a and ws_b.
    index
        .upsert(ResumableThreadRow {
            execution_id: "exec-alpha".into(),
            harness: "cursor-agent".into(),
            acp_session_id: "sess-alpha".into(),
            cwd_digest: compute_cwd_digest(&ws_a),
            title: "Cursor session".into(),
            status: "waiting".into(),
            base_sha: None,
            head_sha: None,
            active_source: ActiveSource::CliLogin,
            updated_at: now_iso8601_utc(),
            selected_model: None,
            selected_options: Default::default(),
        })
        .unwrap();
    index
        .upsert(ResumableThreadRow {
            execution_id: "exec-beta".into(),
            harness: "agy".into(),
            acp_session_id: "sess-beta".into(),
            cwd_digest: compute_cwd_digest(&ws_b),
            title: "Antigravity session".into(),
            status: "waiting".into(),
            base_sha: None,
            head_sha: None,
            active_source: ActiveSource::CliLogin,
            updated_at: now_iso8601_utc(),
            selected_model: None,
            selected_options: Default::default(),
        })
        .unwrap();

    let runtime = AcpRuntime::with_stores(
        store.clone(),
        index.clone(),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );

    // Without env or settings, source is `"default"`.
    let initial = runtime
        .get_workspace_cwd_with_env(None, |_| None)
        .expect("get initial cwd");
    assert_eq!(initial.source, WorkspaceCwdSource::Default);
    assert!(!initial.cwd.is_empty());

    // Reject missing, relative, file before any state mutation.
    assert_eq!(
        runtime.set_workspace_cwd_with_env(
            &dir.path().join("missing-dir").to_string_lossy(),
            None,
            |_| None
        ),
        Err(WorkspaceCwdError::NotFound)
    );
    assert_eq!(
        runtime.set_workspace_cwd_with_env("relative/path", None, |_| None),
        Err(WorkspaceCwdError::RelativePath)
    );
    assert_eq!(
        runtime.set_workspace_cwd_with_env(&a_file.to_string_lossy(), None, |_| None),
        Err(WorkspaceCwdError::NotADirectory)
    );

    // Spawn an idle child on the runtime and switch to `ws_a`.
    let idle_child = if cfg!(windows) {
        Command::new("ping")
            .args(["-n", "30", "127.0.0.1"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn idle windows child")
    } else {
        let mut cmd = Command::new("sleep");
        cmd.arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        super::super::process_tree::configure_process_group(&mut cmd);
        cmd.spawn().expect("spawn idle unix child")
    };
    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.child = Some(idle_child);
        rt.meta.ready = true;
    }
    assert!(runtime.is_child_running());

    let set_a = runtime
        .set_workspace_cwd_with_env(&ws_a.to_string_lossy(), None, |_| None)
        .expect("set workspace cwd to ws_a");
    assert_eq!(
        set_a,
        WorkspaceCwdDto {
            cwd: canon_a.clone(),
            source: WorkspaceCwdSource::Settings,
        }
    );
    assert_eq!(
        serde_json::to_value(&set_a).unwrap(),
        serde_json::json!({ "cwd": canon_a, "source": "settings" })
    );
    assert!(
        !runtime.is_child_running(),
        "switching workspace cwd must stop the idle child"
    );
    assert_eq!(runtime.workspace_cwd(), PathBuf::from(&canon_a));
    assert_eq!(store.load().unwrap().workspace_cwd.as_deref(), Some(canon_a.as_str()));

    // `acp_list_resumable` now filters by `ws_a`'s cwd digest.
    let resumable_a = runtime.list_resumable();
    assert_eq!(resumable_a.len(), 1);
    assert_eq!(resumable_a[0].execution_id, "exec-alpha");

    // Refuse with `"thread_running"` while a thread is `running`.
    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.threads.push(make_idle_thread("exec-run", "running", false));
    }
    let running_err = runtime
        .set_workspace_cwd_with_env(&ws_b.to_string_lossy(), None, |_| None)
        .expect_err("must refuse while thread is running");
    assert_eq!(running_err, WorkspaceCwdError::ThreadRunning);
    assert_eq!(
        serde_json::to_value(running_err).unwrap(),
        serde_json::json!("thread_running")
    );
    assert_eq!(runtime.workspace_cwd(), PathBuf::from(&canon_a));

    // Refuse with `"thread_running"` while a thread is `loading_session`.
    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.threads[0].status = "waiting".into();
        rt.threads[0].loading_session = true;
    }
    let loading_err = runtime
        .set_workspace_cwd_with_env(&ws_b.to_string_lossy(), None, |_| None)
        .expect_err("must refuse while thread is loading_session");
    assert_eq!(loading_err, WorkspaceCwdError::ThreadRunning);
    assert_eq!(runtime.workspace_cwd(), PathBuf::from(&canon_a));

    // Once idle (`waiting` + `!loading_session`), switching to `ws_b` succeeds and updates resumable list.
    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.threads[0].loading_session = false;
    }
    let set_b = runtime
        .set_workspace_cwd_with_env(&ws_b.to_string_lossy(), None, |_| None)
        .expect("set workspace cwd to ws_b");
    assert_eq!(set_b.cwd, canon_b);
    assert_eq!(set_b.source, WorkspaceCwdSource::Settings);
    assert_eq!(runtime.workspace_cwd(), PathBuf::from(&canon_b));

    let resumable_b = runtime.list_resumable();
    assert_eq!(resumable_b.len(), 1);
    assert_eq!(resumable_b[0].execution_id, "exec-beta");

    // Fresh runtime hydrates persisted `workspace_cwd` at startup (when env is unset).
    if std::env::var(WORKSPACE_CWD_ENV_VAR)
        .ok()
        .filter(|v| !v.trim().is_empty())
        .is_none()
    {
        let restarted = AcpRuntime::with_stores(
            SettingsStore::new(settings_path),
            ThreadIndexStore::new(index_path),
            Arc::new(crate::keychain::InMemoryKeychain::new()),
        );
        assert_eq!(restarted.workspace_cwd(), PathBuf::from(&canon_b));
        let got = crate::acp::commands::settings::get_workspace_cwd_impl(&restarted, None)
            .expect("get_workspace_cwd_impl after restart");
        assert_eq!(got.cwd, canon_b);
        assert_eq!(got.source, WorkspaceCwdSource::Settings);
    }
}

#[test]
fn workspace_cwd_env_override_precedence_beats_global_and_project_settings() {
    let dir = tempfile::tempdir().expect("tempdir");
    let ws_global = dir.path().join("ws-global");
    let ws_proj = dir.path().join("ws-proj");
    let ws_env = dir.path().join("ws-env");
    let ws_next = dir.path().join("ws-next");
    for d in [&ws_global, &ws_proj, &ws_env, &ws_next] {
        std::fs::create_dir_all(d).unwrap();
    }
    let canon_global = validate_workspace_cwd(&ws_global.to_string_lossy())
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let canon_proj = validate_workspace_cwd(&ws_proj.to_string_lossy())
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let canon_env = validate_workspace_cwd(&ws_env.to_string_lossy())
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let canon_next = validate_workspace_cwd(&ws_next.to_string_lossy())
        .unwrap()
        .to_string_lossy()
        .into_owned();

    let store = SettingsStore::new(dir.path().join("settings.json"));
    store
        .apply_update(SettingsUpdateInput {
            workspace_cwd: Some(ws_global.to_string_lossy().into_owned()),
            ..Default::default()
        })
        .expect("global workspace_cwd");
    store
        .apply_update(SettingsUpdateInput {
            project_id: Some("proj-alpha".into()),
            workspace_cwd: Some(ws_proj.to_string_lossy().into_owned()),
            ..Default::default()
        })
        .expect("project workspace_cwd");

    let empty_readiness = BTreeMap::new();

    // Without env: global applies globally, project overrides global.
    let view_global = store
        .view(None, &empty_readiness, |_| None)
        .expect("view global");
    assert_eq!(
        view_global.effective.workspace_cwd.as_deref(),
        Some(canon_global.as_str())
    );
    assert_eq!(
        view_global.effective.provenance.get("workspaceCwd"),
        Some(&SettingProvenance::Global)
    );
    assert!(!view_global.effective.env_overrides.contains_key("workspaceCwd"));

    let view_proj = store
        .view(Some("proj-alpha"), &empty_readiness, |_| None)
        .expect("view project");
    assert_eq!(
        view_proj.effective.workspace_cwd.as_deref(),
        Some(canon_proj.as_str())
    );
    assert_eq!(
        view_proj.effective.provenance.get("workspaceCwd"),
        Some(&SettingProvenance::Project)
    );

    // Blank/whitespace env NEVER overrides settings.
    let view_blank = store
        .view(Some("proj-alpha"), &empty_readiness, |k| {
            (k == WORKSPACE_CWD_ENV_VAR).then(|| "   ".to_string())
        })
        .expect("view blank env");
    assert_eq!(
        view_blank.effective.workspace_cwd.as_deref(),
        Some(canon_proj.as_str())
    );
    assert_eq!(
        view_blank.effective.provenance.get("workspaceCwd"),
        Some(&SettingProvenance::Project)
    );

    // Valid `NOUS_HARNESS_CWD` beats both global and project settings and is badged as env override.
    let env_fn = |k: &str| (k == WORKSPACE_CWD_ENV_VAR).then(|| ws_env.to_string_lossy().into_owned());
    let view_env = store
        .view(Some("proj-alpha"), &empty_readiness, env_fn)
        .expect("view env override");
    assert_eq!(
        view_env.effective.workspace_cwd.as_deref(),
        Some(canon_env.as_str())
    );
    assert_eq!(
        view_env.effective.provenance.get("workspaceCwd"),
        Some(&SettingProvenance::Env)
    );
    assert_eq!(
        view_env
            .effective
            .env_overrides
            .get("workspaceCwd")
            .map(String::as_str),
        Some(WORKSPACE_CWD_ENV_VAR)
    );

    // Runtime get/set honors `NOUS_HARNESS_CWD` precedence even after persisting a new setting.
    let runtime = AcpRuntime::with_stores(
        store.clone(),
        ThreadIndexStore::new(dir.path().join("acp-thread-index.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );
    let got_env = runtime
        .get_workspace_cwd_with_env(Some("proj-alpha"), env_fn)
        .expect("get with env");
    assert_eq!(got_env.cwd, canon_env);
    assert_eq!(got_env.source, WorkspaceCwdSource::Env);

    let set_under_env = runtime
        .set_workspace_cwd_with_env(&ws_next.to_string_lossy(), None, env_fn)
        .expect("set under env override");
    assert_eq!(set_under_env.cwd, canon_env);
    assert_eq!(set_under_env.source, WorkspaceCwdSource::Env);
    assert_eq!(runtime.workspace_cwd(), PathBuf::from(&canon_env));
    // Persisted value is saved for future launches without the env override.
    assert_eq!(
        store.load().unwrap().workspace_cwd.as_deref(),
        Some(canon_next.as_str())
    );
    let got_after_env_cleared = runtime
        .get_workspace_cwd_with_env(None, |_| None)
        .expect("get without env");
    assert_eq!(got_after_env_cleared.cwd, canon_next);
    assert_eq!(got_after_env_cleared.source, WorkspaceCwdSource::Settings);

    // Verify real process-env `NOUS_HARNESS_CWD` startup hydration in an isolated child process.
    let exe = std::env::current_exe().expect("current test exe");
    let out = Command::new(&exe)
        .args([
            "--exact",
            "acp::tests::workspace_and_discovery::workspace_cwd_env_startup_child_helper",
            "--nocapture",
        ])
        .env("NOUS_APP_DATA_DIR", dir.path())
        .env("NOUS_HARNESS_CWD", &ws_env)
        .env("NOUS_TEST_WORKSPACE_CWD_EXPECTED", &canon_env)
        .output()
        .expect("spawn env startup helper");
    assert!(
        out.status.success(),
        "env startup helper failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[test]
fn workspace_cwd_env_startup_child_helper() {
    let Ok(expected) = std::env::var("NOUS_TEST_WORKSPACE_CWD_EXPECTED") else {
        return;
    };
    let runtime = AcpRuntime::new();
    assert_eq!(runtime.workspace_cwd(), PathBuf::from(&expected));
    let dto = crate::acp::commands::settings::get_workspace_cwd_impl(&runtime, None)
        .expect("get_workspace_cwd_impl");
    assert_eq!(dto.cwd, expected);
    assert_eq!(dto.source, WorkspaceCwdSource::Env);
}

#[test]
fn binary_discovery_fallthrough_skips_non_executable_dirs_and_non_absolute_path_entries() {
    let mut fs_map: StdHashMap<PathBuf, CandidateFileInfo> = StdHashMap::new();
    // 1. First absolute PATH dir has a directory named `agy` (not a file).
    fs_map.insert(
        PathBuf::from("/opt/dir-hit/agy"),
        CandidateFileInfo {
            is_file: false,
            is_executable: true,
        },
    );
    // 2. Relative PATH entry has a regular executable `agy` — MUST BE SKIPPED!
    fs_map.insert(
        PathBuf::from("relative/bin/agy"),
        CandidateFileInfo {
            is_file: true,
            is_executable: true,
        },
    );
    fs_map.insert(
        PathBuf::from("./agy"),
        CandidateFileInfo {
            is_file: true,
            is_executable: true,
        },
    );
    // 3. Second absolute PATH dir has a non-executable regular file `agy` — MUST FALL THROUGH!
    fs_map.insert(
        PathBuf::from("/opt/non-exec/agy"),
        CandidateFileInfo {
            is_file: true,
            is_executable: false,
        },
    );
    // 4. Third absolute PATH dir has a real executable `agy`.
    fs_map.insert(
        PathBuf::from("/opt/real/bin/agy"),
        CandidateFileInfo {
            is_file: true,
            is_executable: true,
        },
    );
    // 5. Known install dir also has `agy`.
    fs_map.insert(
        PathBuf::from("/home/dev/.local/bin/agy"),
        CandidateFileInfo {
            is_file: true,
            is_executable: true,
        },
    );

    let path_var = "/opt/dir-hit:relative/bin:.:/opt/non-exec:/opt/real/bin";
    let resolved = resolve_binary_with(
        &["agy"],
        path_var,
        true,
        DiscoveryPlatform::Posix,
        |k| (k == "HOME").then(|| "/home/dev".to_string()),
        |p| fs_map.get(p).copied(),
    );
    assert_eq!(resolved, Some(PathBuf::from("/opt/real/bin/agy")));

    // Without `/opt/real/bin` in PATH, non-absolute & non-executable entries fall through to `~/.local/bin/agy`.
    let fallback_path = "/opt/dir-hit:relative/bin:.:/opt/non-exec";
    let from_known = resolve_binary_with(
        &["agy"],
        fallback_path,
        true,
        DiscoveryPlatform::Posix,
        |k| (k == "HOME").then(|| "/home/dev".to_string()),
        |p| fs_map.get(p).copied(),
    );
    assert_eq!(from_known, Some(PathBuf::from("/home/dev/.local/bin/agy")));

    // With `include_known_dirs = false`, only valid absolute executable PATH hits resolve.
    let no_known = resolve_binary_with(
        &["agy"],
        fallback_path,
        false,
        DiscoveryPlatform::Posix,
        |k| (k == "HOME").then(|| "/home/dev".to_string()),
        |p| fs_map.get(p).copied(),
    );
    assert_eq!(no_known, None);

    // Cross-platform `resolve_binary_from_env` with empty env returns None cleanly.
    assert_eq!(
        super::super::cli_discovery::resolve_binary_from_env(&["agy"], |_| None),
        None
    );

    // Real filesystem check on Unix: chmod 0644 falls through to chmod 0755; subdirectory falls through.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().expect("tempdir");
        let dir_sub = dir.path().join("first");
        let dir_nonexec = dir.path().join("second");
        let dir_exec = dir.path().join("third");
        std::fs::create_dir_all(dir_sub.join("cursor-agent")).unwrap();
        std::fs::create_dir_all(&dir_nonexec).unwrap();
        std::fs::create_dir_all(&dir_exec).unwrap();

        let nonexec = dir_nonexec.join("cursor-agent");
        std::fs::write(&nonexec, b"#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&nonexec, std::fs::Permissions::from_mode(0o644)).unwrap();

        let exec_bin = write_executable_script(&dir_exec, "cursor-agent", "#!/bin/sh\nexit 0\n");

        let real_path = format!(
            "{}:relative/bin:{}:{}",
            dir_sub.display(),
            dir_nonexec.display(),
            dir_exec.display()
        );
        let found = super::super::cli_discovery::resolve_binary_in_path(
            &["cursor-agent"],
            &real_path,
        );
        assert_eq!(found, Some(exec_bin.clone()));

        // Also exercise `resolve_binary_from_env` with synthetic `HOME/.local/bin` fallback.
        let fake_home = dir.path().join("home-known");
        let local_bin = fake_home.join(".local").join("bin");
        std::fs::create_dir_all(&local_bin).unwrap();
        let known_agy = write_executable_script(&local_bin, "agy", "#!/bin/sh\nexit 0\n");
        let from_env = super::super::cli_discovery::resolve_binary_from_env(&["agy"], |k| {
            match k {
                "PATH" => Some(format!("{}:relative/bin", dir_nonexec.display())),
                "HOME" => Some(fake_home.to_string_lossy().into_owned()),
                _ => None,
            }
        });
        assert_eq!(from_env, Some(known_agy));
    }
}

#[test]
fn binary_discovery_windows_pathext_cmd_and_known_dirs_work_cross_platform() {
    let mut fs_map: StdHashMap<PathBuf, CandidateFileInfo> = StdHashMap::new();
    // Directory named `agy.exe` in first PATH entry — must fall through to `agy.cmd`.
    fs_map.insert(
        PathBuf::from(r"C:\tools\agy.exe"),
        CandidateFileInfo {
            is_file: false,
            is_executable: true,
        },
    );
    // Relative & UNC entries — must be skipped.
    fs_map.insert(
        PathBuf::from(r"tools\agy.exe"),
        CandidateFileInfo {
            is_file: true,
            is_executable: true,
        },
    );
    fs_map.insert(
        PathBuf::from(r"\\evil\share\agy.exe"),
        CandidateFileInfo {
            is_file: true,
            is_executable: true,
        },
    );
    // Real `.cmd` shim in `C:\tools`.
    fs_map.insert(
        PathBuf::from(r"C:\tools\agy.cmd"),
        CandidateFileInfo {
            is_file: true,
            is_executable: true,
        },
    );
    // Both `.exe` and `.cmd` in `C:\both` to test PATHEXT ordering.
    fs_map.insert(
        PathBuf::from(r"C:\both\agy.exe"),
        CandidateFileInfo {
            is_file: true,
            is_executable: true,
        },
    );
    fs_map.insert(
        PathBuf::from(r"C:\both\agy.cmd"),
        CandidateFileInfo {
            is_file: true,
            is_executable: true,
        },
    );
    // Unsafe `.vbs` extension must never resolve even if present in PATHEXT.
    fs_map.insert(
        PathBuf::from(r"C:\unsafe\agy.vbs"),
        CandidateFileInfo {
            is_file: true,
            is_executable: true,
        },
    );
    // Known install dirs on Windows.
    fs_map.insert(
        PathBuf::from(r"C:\Users\dev\AppData\Local\agy\bin\agy.cmd"),
        CandidateFileInfo {
            is_file: true,
            is_executable: true,
        },
    );
    fs_map.insert(
        PathBuf::from(r"C:\Users\dev\.local\bin\cursor-agent.exe"),
        CandidateFileInfo {
            is_file: true,
            is_executable: true,
        },
    );

    // 1. Default PATHEXT skips non-absolute/UNC, falls through non-file `agy.exe`, resolves `agy.cmd`.
    let found_cmd = resolve_binary_with(
        &["agy"],
        r"tools;\\evil\share;C:rel;\rootrel;C:\tools",
        false,
        DiscoveryPlatform::Windows,
        |_| None,
        |p| fs_map.get(p).copied(),
    );
    assert_eq!(found_cmd, Some(PathBuf::from(r"C:\tools\agy.cmd")));

    // 2. Default PATHEXT (`.COM;.EXE;.BAT;.CMD`) prefers `.exe` ahead of `.cmd`.
    let default_order = resolve_binary_with(
        &["agy"],
        r"C:\both",
        false,
        DiscoveryPlatform::Windows,
        |_| None,
        |p| fs_map.get(p).copied(),
    );
    assert_eq!(default_order, Some(PathBuf::from(r"C:\both\agy.exe")));

    // 3. Explicit PATHEXT (`.CMD;.EXE`) prefers `.cmd` ahead of `.exe`.
    let custom_order = resolve_binary_with(
        &["agy"],
        r"C:\both",
        false,
        DiscoveryPlatform::Windows,
        |k| (k == "PATHEXT").then(|| ".CMD;.EXE".to_string()),
        |p| fs_map.get(p).copied(),
    );
    assert_eq!(custom_order, Some(PathBuf::from(r"C:\both\agy.cmd")));

    // 4. Non-allowlisted PATHEXT extensions (`.VBS`, `.JS`, `.PS1`) are ignored.
    let unsafe_ext = resolve_binary_with(
        &["agy"],
        r"C:\unsafe",
        false,
        DiscoveryPlatform::Windows,
        |k| (k == "PATHEXT").then(|| ".VBS;.JS;.PS1".to_string()),
        |p| fs_map.get(p).copied(),
    );
    assert_eq!(unsafe_ext, None);

    // 5. Known Windows install directories: `%LOCALAPPDATA%\agy\bin` and `%USERPROFILE%\.local\bin`.
    let win_env = |k: &str| match k {
        "USERPROFILE" => Some(r"C:\Users\dev".to_string()),
        "LOCALAPPDATA" => Some(r"C:\Users\dev\AppData\Local".to_string()),
        _ => None,
    };
    let agy_known = resolve_binary_with(
        &["agy"],
        "",
        true,
        DiscoveryPlatform::Windows,
        win_env,
        |p| fs_map.get(p).copied(),
    );
    assert_eq!(
        agy_known,
        Some(PathBuf::from(r"C:\Users\dev\AppData\Local\agy\bin\agy.cmd"))
    );
    let cursor_known = resolve_binary_with(
        &["cursor-agent"],
        "",
        true,
        DiscoveryPlatform::Windows,
        win_env,
        |p| fs_map.get(p).copied(),
    );
    assert_eq!(
        cursor_known,
        Some(PathBuf::from(r"C:\Users\dev\.local\bin\cursor-agent.exe"))
    );

    // 6. Windows System32 taskkill path validation (never relative, never PATH-based).
    assert_eq!(
        windows_taskkill_path_from_env(|k| (k == "SystemRoot").then(|| r"D:\WinOS".into())),
        PathBuf::from(r"D:\WinOS\System32\taskkill.exe")
    );
    assert_eq!(
        windows_taskkill_path_from_env(|k| (k == "SystemRoot").then(|| r"relative\dir".into())),
        PathBuf::from(r"C:\Windows\System32\taskkill.exe")
    );
    assert_eq!(
        windows_taskkill_path_from_env(|k| (k == "SystemRoot").then(|| r"C:\Windows\..\evil".into())),
        PathBuf::from(r"C:\Windows\System32\taskkill.exe")
    );
}

#[test]
fn version_line_sanitizer_rejects_secrets_and_oversized_lines() {
    assert_eq!(
        parse_sanitized_version_line(b"agy 1.5.26\nextra details\n"),
        Some("agy 1.5.26".to_string())
    );
    assert_eq!(parse_sanitized_version_line(b""), None);
    assert_eq!(parse_sanitized_version_line(b"Bearer abcdef1234567890"), None);
    assert_eq!(parse_sanitized_version_line(b"secret=12345"), None);
    assert_eq!(parse_sanitized_version_line(b"token=xyz"), None);
    assert_eq!(
        parse_sanitized_version_line("a".repeat(81).as_bytes()),
        None
    );
    assert_eq!(VERSION_PROBE_TIMEOUT, Duration::from_secs(2));
    assert_eq!(VERSION_PROBE_MAX_BYTES, 256);
}

#[cfg(unix)]
#[test]
fn version_line_kills_hung_child_within_bound_caps_output_and_caches_per_path() {
    super::super::cli_discovery::clear_version_cache_for_test();
    let dir = tempfile::tempdir().expect("tempdir");

    // 1. Hung `--version` that also spawns a sleeping grandchild: returns None within the bound
    //    and both the child and grandchild are gone.
    let child_pid_file = dir.path().join("hung-child.pid");
    let grandchild_pid_file = dir.path().join("hung-grandchild.pid");
    let hung_script = write_executable_script(
        dir.path(),
        "hung-cli",
        &format!(
            "#!/bin/sh\necho $$ > \"{}\"\nsleep 30 &\necho $! > \"{}\"\nsleep 30\n",
            child_pid_file.display(),
            grandchild_pid_file.display()
        ),
    );

    let started = Instant::now();
    let res = super::super::cli_discovery::probe_version_line_uncached(
        &hung_script,
        Duration::from_millis(250),
    );
    let elapsed = started.elapsed();
    assert_eq!(res, None);
    assert!(
        elapsed < Duration::from_secs(2),
        "hung --version took too long: {elapsed:?}"
    );
    if let Some(cpid) = wait_for_pid_file(&child_pid_file, Duration::from_millis(200)) {
        assert!(
            wait_until_pid_gone(cpid, Duration::from_secs(2)),
            "hung --version child PID {cpid} must be gone after timeout"
        );
    }
    if let Some(gpid) = wait_for_pid_file(&grandchild_pid_file, Duration::from_millis(200)) {
        assert!(
            wait_until_pid_gone(gpid, Duration::from_secs(2)),
            "hung --version grandchild PID {gpid} must be gone after timeout"
        );
    }

    // Also verify default `version_line` (~2 s timeout) returns within bound and caches the negative hit.
    let hung_default_pid = dir.path().join("hung-default.pid");
    let hung_default = write_executable_script(
        dir.path(),
        "hung-default-cli",
        &format!(
            "#!/bin/sh\necho $$ > \"{}\"\nsleep 30\n",
            hung_default_pid.display()
        ),
    );
    let t0 = Instant::now();
    assert_eq!(version_line(&hung_default), None);
    let first_elapsed = t0.elapsed();
    assert!(
        first_elapsed >= Duration::from_millis(1800) && first_elapsed < Duration::from_secs(4),
        "default version_line timeout should be ~2s, got {first_elapsed:?}"
    );
    if let Some(cpid) = wait_for_pid_file(&hung_default_pid, Duration::from_millis(200)) {
        assert!(
            wait_until_pid_gone(cpid, Duration::from_secs(2)),
            "default hung child PID {cpid} must be gone"
        );
    }
    // Second call hits the negative in-memory cache immediately.
    let t1 = Instant::now();
    assert_eq!(version_line(&hung_default), None);
    assert!(
        t1.elapsed() < Duration::from_millis(200),
        "cached version_line miss must return immediately"
    );

    // 2. Script reading stdin cannot hang because stdin is Stdio::null().
    let stdin_reader = write_executable_script(
        dir.path(),
        "stdin-cli",
        "#!/bin/sh\ncat >/dev/null\necho 'stdin-ok 2.0.0'\n",
    );
    assert_eq!(version_line(&stdin_reader), Some("stdin-ok 2.0.0".into()));

    // 3. Noisy script emitting > 256 bytes is capped cleanly and returns line 1;
    //    oversized single-line (> 80 bytes) and non-zero short error exits return None.
    let noisy = write_executable_script(
        dir.path(),
        "noisy-cli",
        "#!/bin/sh\necho 'noisy 3.1.4'\nyes '0123456789abcdef' | head -c 65536\n",
    );
    assert_eq!(version_line(&noisy), Some("noisy 3.1.4".into()));

    let long_line = write_executable_script(
        dir.path(),
        "long-line-cli",
        "#!/bin/sh\nhead -c 512 /dev/zero | tr '\\0' 'a'\n",
    );
    assert_eq!(version_line(&long_line), None);

    let failing_cli = write_executable_script(
        dir.path(),
        "failing-cli",
        "#!/bin/sh\necho 'unknown flag --version'\nexit 1\n",
    );
    assert_eq!(version_line(&failing_cli), None);

    // Minor 3: non-zero exit codes (e.g. exit 1/2 usage banners >= 256 bytes)
    // must be rejected even when stdout reaches the 256-byte read cap.
    let failing_verbose_cli = write_executable_script(
        dir.path(),
        "failing-verbose-cli",
        "#!/bin/sh\necho 'Usage: fake-cli [options]'\nhead -c 512 /dev/zero | tr '\\0' 'x'\necho ''\nexit 1\n",
    );
    assert_eq!(version_line(&failing_verbose_cli), None);

    let failing_verbose_exit2 = write_executable_script(
        dir.path(),
        "failing-verbose-exit2",
        "#!/bin/sh\necho 'error: unrecognized option --version'\nhead -c 512 /dev/zero | tr '\\0' 'y'\necho ''\nexit 2\n",
    );
    assert_eq!(version_line(&failing_verbose_exit2), None);

    // 4. In-memory cache per binary path invokes the binary only once.
    let counter_file = dir.path().join("version-count.txt");
    let counted = write_executable_script(
        dir.path(),
        "counted-cli",
        &format!(
            "#!/bin/sh\necho x >> \"{}\"\necho 'counted 4.2.0'\n",
            counter_file.display()
        ),
    );
    assert_eq!(version_line(&counted), Some("counted 4.2.0".into()));
    assert_eq!(version_line(&counted), Some("counted 4.2.0".into()));
    assert_eq!(version_line(&counted), Some("counted 4.2.0".into()));
    let lines = std::fs::read_to_string(&counter_file)
        .expect("counter file")
        .lines()
        .count();
    assert_eq!(lines, 1, "version_line must cache per binary path");
}

#[test]
fn workspace_cwd_poisoned_runtime_and_deleted_saved_dir_fail_closed_safely() {
    let dir = tempfile::tempdir().expect("tempdir");
    let ephemeral = dir.path().join("ephemeral-repo");
    std::fs::create_dir_all(&ephemeral).unwrap();

    let store = SettingsStore::new(dir.path().join("settings.json"));
    store
        .apply_update(SettingsUpdateInput {
            workspace_cwd: Some(ephemeral.to_string_lossy().into_owned()),
            ..Default::default()
        })
        .expect("save valid workspace_cwd");
    assert!(store.load().unwrap().workspace_cwd.is_some());

    // Delete the saved directory; `load()` drops the stale missing directory gracefully so
    // the operator is not locked out of settings, while saving a missing dir is still rejected.
    std::fs::remove_dir(&ephemeral).unwrap();
    assert_eq!(store.load().unwrap().workspace_cwd, None);
    assert!(matches!(
        store.apply_update(SettingsUpdateInput {
            workspace_cwd: Some(ephemeral.to_string_lossy().into_owned()),
            ..Default::default()
        }),
        Err(crate::settings_store::SettingsError::InvalidWorkspaceCwd(
            WorkspaceCwdError::NotFound
        ))
    ));

    // Tampering settings.json on disk with a relative path, `..` traversal, or sensitive dir MUST fail closed on load.
    std::fs::write(
        store.path(),
        serde_json::to_vec(&serde_json::json!({ "workspaceCwd": "relative/bad" })).unwrap(),
    )
    .unwrap();
    assert!(matches!(
        store.load(),
        Err(crate::settings_store::SettingsError::InvalidWorkspaceCwd(
            WorkspaceCwdError::RelativePath
        ))
    ));

    let tampered_traversal = if cfg!(windows) {
        r"C:\Users\alice\repo\..\..\..\Windows\missing-us16"
    } else {
        "/home/alice/repo/../../../etc/missing-us16"
    };
    std::fs::write(
        store.path(),
        serde_json::to_vec(&serde_json::json!({ "workspaceCwd": tampered_traversal })).unwrap(),
    )
    .unwrap();
    assert!(matches!(
        store.load(),
        Err(crate::settings_store::SettingsError::InvalidWorkspaceCwd(
            WorkspaceCwdError::InvalidPath
        ))
    ));

    // Poisoned AcpRuntime refuses both get and set fail-closed.
    let clean_store = SettingsStore::new(dir.path().join("clean-settings.json"));
    let runtime = AcpRuntime::with_stores(
        clean_store,
        ThreadIndexStore::new(dir.path().join("clean-index.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );
    let rt_clone = Arc::clone(&runtime);
    let _ = std::thread::spawn(move || {
        let _guard = rt_clone.shared.runtime.lock().unwrap();
        panic!("intentional poison for US-16 fail-closed check");
    })
    .join();
    assert_eq!(
        crate::acp::commands::settings::get_workspace_cwd_impl(&runtime, None),
        Err(crate::contract::Refusal::HostUnavailable)
    );
    assert_eq!(
        crate::acp::commands::settings::set_workspace_cwd_impl(
            &runtime,
            &dir.path().to_string_lossy(),
            None
        ),
        Err(WorkspaceCwdError::HostUnavailable)
    );
}

#[cfg(unix)]
#[test]
fn process_group_reap_kills_grandchild_on_sigterm_and_sigkill_escalation() {
    let dir = tempfile::tempdir().expect("tempdir");

    // Case A: normal child + sleeping grandchild (SIGTERM kills group cleanly).
    let gc_pid_file = dir.path().join("gc-term.pid");
    let script_term = write_executable_script(
        dir.path(),
        "spawn-grandchild-term.sh",
        &format!(
            "#!/bin/sh\nsleep 60 &\necho $! > \"{}\"\nexec sleep 60\n",
            gc_pid_file.display()
        ),
    );
    let mut cmd = Command::new(&script_term);
    super::super::process_tree::configure_process_group(&mut cmd);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let child = cmd.spawn().expect("spawn group child");
    let child_pid = child.id();
    let gc_pid = wait_for_pid_file(&gc_pid_file, Duration::from_secs(2))
        .expect("grandchild pid should be written");
    assert!(pid_is_alive(child_pid));
    assert!(pid_is_alive(gc_pid));

    let mut slot = Some(child);
    let outcome = reap_child(&mut slot, Duration::from_secs(2));
    assert!(matches!(outcome, ReapOutcome::Reaped(_)));
    assert!(slot.is_none());
    assert!(
        wait_until_pid_gone(child_pid, Duration::from_secs(2)),
        "child PID {child_pid} must be reaped"
    );
    assert!(
        wait_until_pid_gone(gc_pid, Duration::from_secs(2)),
        "grandchild PID {gc_pid} must be killed by process-group reap"
    );

    // Case B: child + grandchild ignore SIGTERM -> reap_child escalates to SIGKILL after grace.
    let gc_kill_pid_file = dir.path().join("gc-kill.pid");
    let script_kill = write_executable_script(
        dir.path(),
        "spawn-grandchild-kill.sh",
        &format!(
            "#!/bin/sh\ntrap '' TERM\nsh -c \"trap '' TERM; sleep 60\" &\necho $! > \"{}\"\nwhile true; do sleep 1; done\n",
            gc_kill_pid_file.display()
        ),
    );
    let mut cmd_kill = Command::new(&script_kill);
    super::super::process_tree::configure_process_group(&mut cmd_kill);
    cmd_kill
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let stubborn = cmd_kill.spawn().expect("spawn stubborn group child");
    let stubborn_pid = stubborn.id();
    let stubborn_gc_pid = wait_for_pid_file(&gc_kill_pid_file, Duration::from_secs(2))
        .expect("stubborn grandchild pid");
    assert!(pid_is_alive(stubborn_pid));
    assert!(pid_is_alive(stubborn_gc_pid));

    let mut stubborn_slot = Some(stubborn);
    let outcome_kill = reap_child(&mut stubborn_slot, Duration::from_millis(600));
    assert!(matches!(outcome_kill, ReapOutcome::Reaped(_)));
    assert!(
        wait_until_pid_gone(stubborn_pid, Duration::from_secs(2)),
        "stubborn child PID {stubborn_pid} must be killed by SIGKILL escalation"
    );
    assert!(
        wait_until_pid_gone(stubborn_gc_pid, Duration::from_secs(2)),
        "stubborn grandchild PID {stubborn_gc_pid} must be killed by SIGKILL escalation"
    );

    // Case C: full `AcpRuntime::ensure()` spawns ACP child in its own process group,
    // and `AcpRuntime::shutdown()` (`stop_child`) reaps the grandchild.
    let acp_gc_pid_file = dir.path().join("acp-gc.pid");
    let mock_acp = write_executable_script(
        dir.path(),
        "mock-acp-grandchild",
        &format!(
            "#!/bin/sh\nsleep 60 &\necho $! > \"{}\"\nwhile IFS= read -r line; do\n  case \"$line\" in\n    *\"\\\"initialize\\\"\"*)\n      echo '{{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{{\"protocolVersion\":1,\"authMethods\":[]}}}}'\n      ;;\n  esac\ndone\n",
            acp_gc_pid_file.display()
        ),
    );

    let ws = dir.path().join("ws-pg");
    std::fs::create_dir_all(&ws).unwrap();
    let store = SettingsStore::new(dir.path().join("settings-pg.json"));
    let mut cfg = GlobalSettings::default();
    cfg.providers.get_mut("cursor-agent").unwrap().binary_path =
        mock_acp.to_string_lossy().into_owned();
    store.save(&cfg).unwrap();

    let runtime = AcpRuntime::with_stores(
        store,
        ThreadIndexStore::new(dir.path().join("index-pg.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );
    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.meta.harness = "cursor-agent".into();
        rt.meta.cwd = ws;
    }

    runtime.ensure().expect("ensure mock ACP child");
    let acp_gc_pid = wait_for_pid_file(&acp_gc_pid_file, Duration::from_secs(2))
        .expect("ACP mock grandchild pid");
    assert!(pid_is_alive(acp_gc_pid));

    assert!(runtime.shutdown(Duration::from_secs(2)));
    assert!(
        wait_until_pid_gone(acp_gc_pid, Duration::from_secs(2)),
        "ACP shutdown/stop_child must kill grandchild PID {acp_gc_pid}"
    );
}

#[cfg(unix)]
#[test]
fn same_cwd_save_marks_open_threads_for_session_recovery_so_turn_2_succeeds_and_real_switch_clears_policy() {
    let dir = tempfile::tempdir().expect("tempdir");
    let ws_a = dir.path().join("ws-same-a");
    let ws_b = dir.path().join("ws-same-b");
    let ws_env = dir.path().join("ws-same-env");
    std::fs::create_dir_all(&ws_a).unwrap();
    std::fs::create_dir_all(&ws_b).unwrap();
    std::fs::create_dir_all(&ws_env).unwrap();

    let canon_a = validate_workspace_cwd(&ws_a.to_string_lossy())
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let canon_b = validate_workspace_cwd(&ws_b.to_string_lossy())
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let canon_env = validate_workspace_cwd(&ws_env.to_string_lossy())
        .unwrap()
        .to_string_lossy()
        .into_owned();

    let admission = super::fixtures::spawn_wp12_admission_server(dir.path());
    let mock_script =
        super::fixtures::write_mock_acp_harness_script(dir.path(), "mock-same-cwd", "ok");

    let store = SettingsStore::new(dir.path().join("settings-same.json"));
    let mut cfg = GlobalSettings {
        workspace_cwd: Some(canon_a.clone()),
        ..Default::default()
    };
    cfg.providers.get_mut("cursor-agent").unwrap().binary_path =
        mock_script.to_string_lossy().into_owned();
    store.save(&cfg).unwrap();

    let runtime = AcpRuntime::with_stores(
        store,
        ThreadIndexStore::new(dir.path().join("index-same.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );
    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.meta.harness = "cursor-agent".into();
        rt.meta.cwd = PathBuf::from(&canon_a);
    }
    *runtime
        .shared
        .admission_endpoint_for_test
        .lock()
        .unwrap() = Some(admission.endpoint_file.clone());
    {
        let mut ov = runtime.shared.signed_in_overrides_for_test.lock().unwrap();
        ov.insert("cursor-agent".into(), Some(true));
    }

    // Open a thread in ws_a and complete Turn 1.
    let opened = runtime.open("sess.same-cwd.1");
    assert!(opened.ok, "open failed: {opened:?}");
    let exec_id = opened.execution_id.expect("exec id");

    let turn1 = runtime.prompt(&exec_id, "Turn 1 in ws_a");
    assert!(turn1.ok, "turn1 failed: {turn1:?}");
    assert!(runtime.is_child_running(), "child should stay alive after Turn 1");

    // Save the SAME canonical cwd: idle child must be stopped, open thread kept
    // and marked for session recovery so Turn 2 succeeds cleanly.
    let same_save = runtime
        .set_workspace_cwd_with_env(&ws_a.to_string_lossy(), None, |_| None)
        .expect("same-cwd save should succeed");
    assert_eq!(same_save.cwd, canon_a);
    assert_eq!(same_save.source, WorkspaceCwdSource::Settings);
    assert!(
        !runtime.is_child_running(),
        "same-cwd save must still stop the idle child"
    );
    {
        let rt = runtime.shared.runtime.lock().unwrap();
        assert!(!rt.meta.ready);
        assert_eq!(rt.threads.len(), 1);
        assert!(
            rt.turn_states
                .get(&exec_id)
                .is_some_and(|ts| ts.needs_session_recovery),
            "open thread must be marked for session recovery after same-cwd child stop"
        );
    }

    let turn2 = runtime.prompt(&exec_id, "Turn 2 after same-cwd save");
    assert!(
        turn2.ok,
        "Turn 2 after same-cwd save must recover and succeed: {turn2:?}"
    );
    assert_eq!(turn2.status.as_deref(), Some("waiting"));

    // Populate runtime maps & policy.thread_fallback_states, then switch to ws_b:
    // all workspace-scoped runtime maps AND policy.thread_fallback_states must be cleared.
    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.thread_active_sources
            .insert(exec_id.clone(), ActiveSource::CliLogin);
        rt.thread_handoff_summaries.insert(
            exec_id.clone(),
            HandoffContextSummaryDto {
                from_harness: "cursor-agent".into(),
                includes_task: true,
                turn_count: 2,
                active_decision_count: 1,
                superseded_decision_count: 0,
                includes_open_items: false,
                touched_path_count: 0,
            },
        );
        rt.thread_task_ids.insert(exec_id.clone(), "task-1".into());
        rt.meta.models.push(ModelChoice {
            id: "composer-1".into(),
            label: "Composer 1".into(),
        });
        let mut policy = runtime.shared.policy.lock().unwrap();
        let mut fb = ThreadFallbackState::default();
        fb.visited_harnesses.insert("cursor-agent".into());
        fb.last_k5_context_block = Some("k5-block".into());
        policy.thread_fallback_states.insert(exec_id.clone(), fb);
    }

    let switch_b = runtime
        .set_workspace_cwd_with_env(&ws_b.to_string_lossy(), None, |_| None)
        .expect("switch to ws_b");
    assert_eq!(switch_b.cwd, canon_b);
    assert!(!runtime.is_child_running());
    {
        let rt = runtime.shared.runtime.lock().unwrap();
        assert_eq!(rt.meta.cwd, PathBuf::from(&canon_b));
        assert!(!rt.meta.ready);
        assert!(rt.threads.is_empty());
        assert!(rt.turn_states.is_empty());
        assert!(rt.thread_active_sources.is_empty());
        assert!(rt.thread_handoff_summaries.is_empty());
        assert!(rt.thread_task_ids.is_empty());
        assert!(rt.meta.models.is_empty());
        let policy = runtime.shared.policy.lock().unwrap();
        assert!(
            policy.thread_fallback_states.is_empty(),
            "real cwd switch must clear policy.thread_fallback_states"
        );
    }

    // NOUS_HARNESS_CWD branch when `rt.meta.cwd != env_canon` uses the same
    // shared transition helper and clears stale threads + policy.thread_fallback_states.
    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.threads.push(make_idle_thread("exec-stale", "waiting", false));
        rt.meta.ready = true;
        let mut policy = runtime.shared.policy.lock().unwrap();
        policy
            .thread_fallback_states
            .insert("exec-stale".into(), ThreadFallbackState::default());
    }
    let env_switch = runtime
        .set_workspace_cwd_with_env(&ws_a.to_string_lossy(), None, |k| {
            (k == WORKSPACE_CWD_ENV_VAR).then(|| ws_env.to_string_lossy().into_owned())
        })
        .expect("env override switch");
    assert_eq!(env_switch.cwd, canon_env);
    assert_eq!(env_switch.source, WorkspaceCwdSource::Env);
    {
        let rt = runtime.shared.runtime.lock().unwrap();
        assert_eq!(rt.meta.cwd, PathBuf::from(&canon_env));
        assert!(!rt.meta.ready);
        assert!(rt.threads.is_empty());
        let policy = runtime.shared.policy.lock().unwrap();
        assert!(
            policy.thread_fallback_states.is_empty(),
            "NOUS_HARNESS_CWD transition must clear policy.thread_fallback_states"
        );
    }

    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[test]
fn workspace_cwd_refusal_preserves_settings_and_unbound_project_applies_to_runtime() {
    let dir = tempfile::tempdir().expect("tempdir");
    let ws_a = dir.path().join("ws-refuse-a");
    let ws_b = dir.path().join("ws-refuse-b");
    let ws_c = dir.path().join("ws-refuse-c");
    for d in [&ws_a, &ws_b, &ws_c] {
        std::fs::create_dir_all(d).unwrap();
    }
    let canon_a = validate_workspace_cwd(&ws_a.to_string_lossy())
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let canon_b = validate_workspace_cwd(&ws_b.to_string_lossy())
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let canon_c = validate_workspace_cwd(&ws_c.to_string_lossy())
        .unwrap()
        .to_string_lossy()
        .into_owned();

    let store = SettingsStore::new(dir.path().join("settings-refuse.json"));
    let runtime = AcpRuntime::with_stores(
        store.clone(),
        ThreadIndexStore::new(dir.path().join("index-refuse.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );

    // 1. Seed ws_a cleanly.
    runtime
        .set_workspace_cwd_with_env(&ws_a.to_string_lossy(), None, |_| None)
        .expect("seed ws_a");
    assert_eq!(runtime.workspace_cwd(), PathBuf::from(&canon_a));
    assert_eq!(
        store.load().unwrap().workspace_cwd.as_deref(),
        Some(canon_a.as_str())
    );

    // 2. Entry refusal while a thread is running leaves settings.json and get_workspace_cwd untouched.
    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.threads.push(make_idle_thread("exec-busy", "running", false));
    }
    assert_eq!(
        runtime.set_workspace_cwd_with_env(&ws_b.to_string_lossy(), None, |_| None),
        Err(WorkspaceCwdError::ThreadRunning)
    );
    assert_eq!(
        store.load().unwrap().workspace_cwd.as_deref(),
        Some(canon_a.as_str())
    );
    assert_eq!(runtime.workspace_cwd(), PathBuf::from(&canon_a));
    assert_eq!(
        runtime
            .get_workspace_cwd_with_env(None, |_| None)
            .expect("get after entry refusal")
            .cwd,
        canon_a
    );

    // 3. TOCTOU race in set_workspace_cwd_with_env_and_hook: thread becomes running
    //    between settings persistence and runtime commit -> settings.json MUST be rolled back!
    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.threads[0].status = "waiting".into();
        rt.threads[0].loading_session = false;
    }
    let rt_race = Arc::clone(&runtime);
    let race_err = runtime.set_workspace_cwd_with_env_and_hook(
        &ws_b.to_string_lossy(),
        None,
        |_| None,
        move || {
            let mut rt = rt_race.shared.runtime.lock().unwrap();
            rt.threads[0].status = "running".into();
        },
    );
    assert_eq!(race_err, Err(WorkspaceCwdError::ThreadRunning));
    assert_eq!(
        store.load().unwrap().workspace_cwd.as_deref(),
        Some(canon_a.as_str()),
        "settings.json must be rolled back after TOCTOU ThreadRunning refusal"
    );
    assert_eq!(runtime.workspace_cwd(), PathBuf::from(&canon_a));
    assert_eq!(
        runtime
            .get_workspace_cwd_with_env(None, |_| None)
            .expect("get after TOCTOU refusal")
            .cwd,
        canon_a,
        "get_workspace_cwd must agree with rt.meta.cwd after refusal"
    );

    // 4. TOCTOU race in settings_update_impl_with_hook: thread starts loading_session
    //    after apply_update and before sync -> settings.json MUST be rolled back!
    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.threads[0].status = "waiting".into();
        rt.threads[0].loading_session = false;
    }
    let rt_settings_race = Arc::clone(&runtime);
    let settings_race_err = crate::acp::commands::settings::settings_update_impl_with_hook(
        &runtime,
        SettingsUpdateInput {
            workspace_cwd: Some(ws_b.to_string_lossy().into_owned()),
            ..Default::default()
        },
        move || {
            let mut rt = rt_settings_race.shared.runtime.lock().unwrap();
            rt.threads[0].loading_session = true;
        },
    );
    assert_eq!(settings_race_err, Err(crate::contract::Refusal::RequestConflict));
    assert_eq!(
        store.load().unwrap().workspace_cwd.as_deref(),
        Some(canon_a.as_str()),
        "settings_update_impl must roll back settings.json on TOCTOU conflict"
    );
    assert_eq!(runtime.workspace_cwd(), PathBuf::from(&canon_a));
    assert_eq!(
        runtime
            .get_workspace_cwd_with_env(None, |_| None)
            .expect("get after settings_update TOCTOU refusal")
            .cwd,
        canon_a
    );

    // 5. TOCTOU refusal when settings.json did NOT exist before removes the transient file.
    let fresh_store = SettingsStore::new(dir.path().join("fresh-settings-refuse.json"));
    let fresh_rt = AcpRuntime::with_stores(
        fresh_store.clone(),
        ThreadIndexStore::new(dir.path().join("fresh-index-refuse.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );
    assert!(!fresh_store.path().exists());
    let initial_cwd = fresh_rt.workspace_cwd();
    let fresh_rt_race = Arc::clone(&fresh_rt);
    let fresh_err = fresh_rt.set_workspace_cwd_with_env_and_hook(
        &ws_b.to_string_lossy(),
        None,
        |_| None,
        move || {
            let mut rt = fresh_rt_race.shared.runtime.lock().unwrap();
            rt.threads
                .push(make_idle_thread("exec-fresh-race", "running", false));
        },
    );
    assert_eq!(fresh_err, Err(WorkspaceCwdError::ThreadRunning));
    assert!(
        !fresh_store.path().exists(),
        "rollback must remove settings.json when it did not exist prior to the refused call"
    );
    assert_eq!(fresh_rt.workspace_cwd(), initial_cwd);
    assert_eq!(
        fresh_rt
            .get_workspace_cwd_with_env(None, |_| None)
            .expect("get on fresh runtime after refusal")
            .cwd,
        initial_cwd.to_string_lossy()
    );

    // 6. When `bound_project == None`, passing `project_id: Some("nous")` applies to the runtime
    //    (updates `rt.meta.cwd`, clears fallback policy state, and stops any idle child).
    {
        let mut rt = runtime.shared.runtime.lock().unwrap();
        rt.threads[0].status = "waiting".into();
        rt.threads[0].loading_session = false;
        let mut policy = runtime.shared.policy.lock().unwrap();
        policy
            .thread_fallback_states
            .insert("exec-busy".into(), ThreadFallbackState::default());
    }
    assert_eq!(runtime.bound_project_id(), None);

    let proj_set = runtime
        .set_workspace_cwd_with_env(&ws_b.to_string_lossy(), Some("nous"), |_| None)
        .expect("project_id set with unbound runtime should apply");
    assert_eq!(proj_set.cwd, canon_b);
    assert_eq!(proj_set.source, WorkspaceCwdSource::Settings);
    assert_eq!(runtime.workspace_cwd(), PathBuf::from(&canon_b));
    assert_eq!(
        runtime
            .get_workspace_cwd_with_env(Some("nous"), |_| None)
            .expect("get project cwd")
            .cwd,
        canon_b
    );
    assert!(
        runtime
            .shared
            .policy
            .lock()
            .unwrap()
            .thread_fallback_states
            .is_empty(),
        "project workspace switch on unbound runtime must clear policy.thread_fallback_states"
    );

    // Same for `settings_update_impl` with `bound_project == None` and `project_id: Some("nous")`.
    if std::env::var(WORKSPACE_CWD_ENV_VAR)
        .ok()
        .filter(|v| !v.trim().is_empty())
        .is_none()
    {
        let updated = crate::acp::commands::settings::settings_update_impl(
            &runtime,
            SettingsUpdateInput {
                project_id: Some("nous".into()),
                workspace_cwd: Some(ws_c.to_string_lossy().into_owned()),
                ..Default::default()
            },
        )
        .expect("settings_update_impl with unbound project");
        assert_eq!(
            updated.effective.workspace_cwd.as_deref(),
            Some(canon_c.as_str())
        );
        assert_eq!(runtime.workspace_cwd(), PathBuf::from(&canon_c));
    }
}
