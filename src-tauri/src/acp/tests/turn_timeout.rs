// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

#[cfg(test)]
use super::super::fallback::classify_fallback_reason_code;
use super::super::turn_settlement::{
    merge_tool_call_update, normalize_explicit_tool_id, settle_open_tools, TOOL_ID_LIMIT,
};
use super::super::turn_watchdog::{
    BoundedIdRing, HOST_SLEEP_OVERRUN_TOLERANCE, MAX_CLOSED_TURN_IDS,
};
use super::super::*;
#[cfg(unix)]
use super::fixtures::{spawn_wp12_admission_server, write_mock_acp_harness_script};
use std::sync::atomic::{AtomicU64, Ordering};

const AGY_92_CHAR_ID_1: &str =
    "call-12345678-1234-1234-1234-1234567890ab-composer_call_abcdef01-2345-6789-abcd-ef0123456789";
#[cfg(unix)]
const AGY_92_CHAR_ID_2: &str =
    "call-22222222-2222-2222-2222-222222222222-composer_call_bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

struct FakeTurnClock {
    millis: AtomicU64,
}

impl FakeTurnClock {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            millis: AtomicU64::new(0),
        })
    }

    fn advance(&self, delta: Duration) {
        self.millis
            .fetch_add(delta.as_millis() as u64, Ordering::SeqCst);
    }
}

impl TurnClock for FakeTurnClock {
    fn now(&self) -> Duration {
        Duration::from_millis(self.millis.load(Ordering::SeqCst))
    }
}

#[cfg(unix)]
fn build_mock_runtime(
    dir: &Path,
    admission_endpoint: &Path,
    cursor_script: &Path,
    agy_script: Option<&Path>,
    auto_fallback: bool,
) -> Arc<AcpRuntime> {
    let ws = dir.join("ws");
    std::fs::create_dir_all(&ws).expect("create workspace");
    let store = SettingsStore::new(dir.join("settings.json"));
    let mut settings = GlobalSettings::default();
    settings.fallback.auto_fallback_enabled = auto_fallback;
    settings
        .providers
        .get_mut("cursor-agent")
        .expect("cursor provider")
        .binary_path = cursor_script.to_string_lossy().into_owned();
    if let Some(agy) = agy_script {
        settings
            .providers
            .get_mut("agy")
            .expect("agy provider")
            .binary_path = agy.to_string_lossy().into_owned();
    }
    store.save(&settings).expect("save settings");

    let runtime = AcpRuntime::with_stores(
        store,
        ThreadIndexStore::new(dir.join("acp-thread-index.json")),
        Arc::new(crate::keychain::InMemoryKeychain::new()),
    );
    {
        let mut rt = runtime.shared.runtime.lock().expect("runtime");
        rt.meta.harness = "cursor-agent".into();
        rt.meta.cwd = ws;
    }
    *runtime
        .shared
        .admission_endpoint_for_test
        .lock()
        .expect("admission") = Some(admission_endpoint.to_path_buf());
    {
        let mut ov = runtime
            .shared
            .signed_in_overrides_for_test
            .lock()
            .expect("signed_in");
        ov.insert("cursor-agent".into(), Some(true));
        if agy_script.is_some() {
            ov.insert("agy".into(), Some(true));
        }
    }
    runtime
}

#[test]
fn default_watchdog_uses_15m_idle_15s_cancel_and_no_wall_clock_ceiling() {
    let cfg = TurnWatchdogConfig::default();
    assert_eq!(cfg.idle_timeout, Duration::from_secs(15 * 60));
    assert_eq!(cfg.cancel_wait_timeout, Duration::from_secs(15));
    assert_eq!(cfg.max_turn_duration, None);
    assert_eq!(HOST_SLEEP_OVERRUN_TOLERANCE, Duration::from_secs(30));
    assert_eq!(TOOL_ID_LIMIT, 160);
    assert_eq!(AGY_92_CHAR_ID_1.len(), 92);

    // Exercise FakeTurnClock cross-platform (Windows + Unix) with zero dead-code warnings.
    let clock = FakeTurnClock::new();
    assert_eq!(clock.now(), Duration::ZERO);
    assert!(!clock.guards_host_sleep_overrun());
    clock.advance(Duration::from_secs(601));
    assert_eq!(clock.now(), Duration::from_secs(601));
    assert!(SystemTurnClock::new().guards_host_sleep_overrun());

    assert_eq!(
        classify_fallback_reason_code(REASON_TURN_IDLE_TIMEOUT),
        "timeout"
    );
    assert_eq!(
        classify_fallback_reason_code(REASON_HARNESS_KILLED_AFTER_CANCEL),
        "timeout"
    );
    assert_eq!(
        classify_fallback_reason_code(REASON_TURN_MAX_DURATION_EXCEEDED),
        "timeout"
    );
    assert_eq!(classify_fallback_reason_code("harness_timeout"), "timeout");
}

#[test]
fn tool_id_normalization_ring_eviction_and_file_settlement_are_cross_platform() {
    // Shared normalization trims and clips to 160 chars (preserving 92-char agy IDs).
    assert_eq!(
        normalize_explicit_tool_id(Some(&format!("  {AGY_92_CHAR_ID_1}  "))).as_deref(),
        Some(AGY_92_CHAR_ID_1)
    );
    assert_eq!(normalize_explicit_tool_id(None), None);
    assert_eq!(normalize_explicit_tool_id(Some("   ")), None);
    let overlong = "x".repeat(200);
    assert_eq!(
        normalize_explicit_tool_id(Some(&overlong)).map(|s| s.len()),
        Some(160)
    );

    // Partial tool_call_update on >80-char and >160-char IDs merges onto the same row.
    let cwd = Path::new(".");
    let mut tools = Vec::new();
    merge_tool_call_update(
        &mut tools,
        &json!({
            "toolCallId": AGY_92_CHAR_ID_1,
            "kind": "edit",
            "title": "Edit src/lib.rs",
            "status": "in_progress"
        }),
        cwd,
        1,
    );
    merge_tool_call_update(
        &mut tools,
        &json!({
            "toolCallId": AGY_92_CHAR_ID_1,
            "status": "completed"
        }),
        cwd,
        1,
    );
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0].id, AGY_92_CHAR_ID_1);
    assert_eq!(tools[0].title, "Edit src/lib.rs");
    assert_eq!(tools[0].status, "completed");

    // BoundedIdRing evicts oldest once capacity is exceeded (newest always protected).
    let mut ring = BoundedIdRing::default();
    for i in 0..(MAX_CLOSED_TURN_IDS + 5) {
        ring.insert(format!("id-{i}"), MAX_CLOSED_TURN_IDS);
    }
    assert_eq!(ring.len(), MAX_CLOSED_TURN_IDS);
    assert!(!ring.contains("id-0"));
    assert!(!ring.contains("id-4"));
    assert!(ring.contains("id-5"));
    assert!(ring.contains(&format!("id-{}", MAX_CLOSED_TURN_IDS + 4)));

    // ToolRow without explicit toolCallId uses "tool" display fallback, which must NEVER
    // poison closed_tool_ids across turns.
    let runtime = AcpRuntime::new();
    super::fixtures::push_test_thread(&runtime, "exec-sentinel", "sess-sentinel");
    {
        let mut rt = runtime.shared.runtime.lock().expect("runtime");
        rt.threads[0].status = "waiting".into();
        let _ = super::super::turn_watchdog::begin_prompt_turn_in_rt(&mut rt, "exec-sentinel");
    }
    runtime.apply_update(
        "sess-sentinel",
        &json!({
            "sessionUpdate": "tool_call",
            "kind": "execute",
            "title": "Anonymous tool 1",
            "status": "running"
        }),
    );
    let _ = runtime.finalize_prompt_turn(
        "exec-sentinel",
        "cursor-agent",
        &Ok(json!({ "stopReason": "cancelled" })),
        None,
        true,
    );
    {
        let mut rt = runtime.shared.runtime.lock().expect("runtime");
        let _ = super::super::turn_watchdog::begin_prompt_turn_in_rt(&mut rt, "exec-sentinel");
    }
    runtime.apply_update(
        "sess-sentinel",
        &json!({
            "sessionUpdate": "tool_call",
            "kind": "execute",
            "title": "Anonymous tool 2",
            "status": "running"
        }),
    );
    let snap = &runtime.threads()[0];
    assert_eq!(
        snap.tools[0].title, "Anonymous tool 2",
        "fallback \"tool\" sentinel must not be blocked across turns"
    );

    // settle_open_tools settles non-"opened" files and edited_files while preserving "opened".
    let mut thread = Thread {
        execution_id: "exec-files".into(),
        prior_execution_id: None,
        pending_continuity_handoff: None,
        acp_session_id: "sess-files".into(),
        harness: "cursor-agent".into(),
        title: "Files".into(),
        status: "running".into(),
        messages: Vec::new(),
        tools: vec![ToolRow {
            id: AGY_92_CHAR_ID_1.into(),
            name: "edit".into(),
            category: "write".into(),
            title: "Edit src/app.rs".into(),
            status: "in_progress".into(),
            target: "src/app.rs".into(),
            diff: String::new(),
            sha: String::new(),
            turn_index: 1,
        }],
        plan: Vec::new(),
        files: vec![
            FileRow {
                path: "README.md".into(),
                status: "opened".into(),
            },
            FileRow {
                path: "src/app.rs".into(),
                status: "in_progress".into(),
            },
        ],
        opened_files: vec![FileRow {
            path: "README.md".into(),
            status: "opened".into(),
        }],
        edited_files: vec![FileRow {
            path: "src/app.rs".into(),
            status: "in_progress".into(),
        }],
        base_sha: None,
        head_sha: None,
        thinking_active: false,
        thinking_ms: 0,
        thinking_started_at: None,
        config_options: Vec::new(),
        selected_model: None,
        selected_options: BTreeMap::new(),
        turn_index: 1,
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
        loading_session: false,
    };
    let emitted = settle_open_tools(&mut thread, false);
    assert_eq!(thread.tools[0].status, "cancelled");
    assert_eq!(thread.files[0].status, "opened");
    assert_eq!(thread.files[1].status, "cancelled");
    assert_eq!(thread.edited_files[0].status, "cancelled");
    assert_eq!(emitted.len(), 1);
    assert_eq!(emitted[0]["path"], "src/app.rs");
    assert_eq!(emitted[0]["toolId"], AGY_92_CHAR_ID_1);
}

#[cfg(unix)]
#[test]
fn active_turn_spanning_over_600s_simulated_time_does_not_timeout_and_settles_open_tools() {
    let dir = tempfile::tempdir().expect("tempdir");
    let admission = spawn_wp12_admission_server(dir.path());
    let script =
        write_mock_acp_harness_script(dir.path(), "mock-progress", "progress_multi_step");
    let runtime = build_mock_runtime(dir.path(), &admission.endpoint_file, &script, None, false);

    let clock = FakeTurnClock::new();
    runtime.set_turn_clock(Arc::clone(&clock) as Arc<dyn TurnClock>);
    // Idle bound = 200 s; each progress step advances simulated time by 150 s
    // across 6+ updates (> 900 s total > 600 s old wall-clock cap!).
    runtime.set_turn_watchdog_config(TurnWatchdogConfig {
        idle_timeout: Duration::from_secs(200),
        cancel_wait_timeout: Duration::from_secs(15),
        max_turn_duration: None,
        poll_interval: Duration::from_millis(5),
    });

    let opened = runtime.open("sess.long.1");
    assert!(opened.ok, "{opened:?}");
    let exec_id = opened.execution_id.expect("exec id");

    // Advance simulated clock by 150 s whenever new live events stream in,
    // accumulating > 750 s (> 600 s) of simulated turn time while staying below
    // the 200 s idle bound between progress events.
    let rt_watch = Arc::clone(&runtime);
    let clock_watch = Arc::clone(&clock);
    let advancer = std::thread::spawn(move || {
        let mut seen = 0usize;
        let mut simulated_steps = 0usize;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && simulated_steps < 6 {
            let count = rt_watch
                .shared
                .emitted_for_test
                .lock()
                .expect("emitted")
                .len();
            if count > seen {
                seen = count;
                clock_watch.advance(Duration::from_secs(150));
                simulated_steps += 1;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        simulated_steps
    });

    let reply = runtime.prompt(&exec_id, "Run a long multi-step build");
    let steps = advancer.join().expect("advancer");

    assert!(
        clock.now() > Duration::from_secs(600),
        "simulated turn duration must exceed old 600 s wall-clock cap (got {:?}, steps={steps})",
        clock.now()
    );
    assert!(reply.ok, "active turn >600s must succeed: {reply:?}");
    assert_eq!(reply.status.as_deref(), Some("waiting"));

    let snap = &runtime.threads()[0];
    assert_eq!(snap.status, "waiting");
    assert!(!snap.thinking_active);
    assert!(snap
        .messages
        .iter()
        .any(|m| m.role == "thought" && m.text.contains("Thinking step 1")));
    assert!(snap
        .messages
        .iter()
        .any(|m| m.role == "agent" && m.text.contains("Long turn succeeded")));

    // Partial `tool_call_update` (without title/kind) preserved `"Run cargo test"`.
    let build_tool = snap
        .tools
        .iter()
        .find(|t| t.id == "tool-build")
        .expect("tool-build");
    assert_eq!(build_tool.title, "Run cargo test");
    assert_eq!(build_tool.status, "completed");

    // Trailing open tool row was settled to `"completed"` on succeeded turn and emitted.
    let open_tool = snap
        .tools
        .iter()
        .find(|t| t.id == "tool-still-open")
        .expect("tool-still-open");
    assert_eq!(open_tool.status, "completed");

    let emitted = runtime
        .shared
        .emitted_for_test
        .lock()
        .expect("emitted")
        .clone();
    assert!(
        emitted
            .iter()
            .any(|e| e["kind"] == "tool" && e["toolId"] == "tool-still-open" && e["status"] == "completed"),
        "settled tool row must be emitted to the UI: {emitted:?}"
    );
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn idle_turn_sends_session_cancel_ends_with_turn_idle_timeout_and_is_fallback_eligible() {
    let dir = tempfile::tempdir().expect("tempdir");
    let admission = spawn_wp12_admission_server(dir.path());
    let script =
        write_mock_acp_harness_script(dir.path(), "mock-idle", "idle_honor_cancel");
    let runtime = build_mock_runtime(dir.path(), &admission.endpoint_file, &script, None, false);

    let clock = FakeTurnClock::new();
    runtime.set_turn_clock(Arc::clone(&clock) as Arc<dyn TurnClock>);
    runtime.set_turn_watchdog_config(TurnWatchdogConfig {
        idle_timeout: Duration::from_secs(900),
        cancel_wait_timeout: Duration::from_secs(15),
        max_turn_duration: None,
        poll_interval: Duration::from_millis(5),
    });

    let opened = runtime.open("sess.idle.1");
    assert!(opened.ok, "{opened:?}");
    let exec_id = opened.execution_id.expect("exec id");

    let rt_watch = Arc::clone(&runtime);
    let clock_watch = Arc::clone(&clock);
    let driver = std::thread::spawn(move || {
        // Wait until the initial running tool_call arrives, then jump 15 min + 1 s.
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            let has_tool = rt_watch
                .threads()
                .first()
                .is_some_and(|t| t.tools.iter().any(|tool| tool.id == "idle-tool-1"));
            if has_tool {
                clock_watch.advance(Duration::from_secs(901));
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        panic!("never observed idle-tool-1");
    });

    let reply = runtime.prompt(&exec_id, "Stall silently");
    driver.join().expect("driver");

    assert!(!reply.ok, "idle turn must fail with turn_idle_timeout: {reply:?}");
    assert_eq!(reply.reason.as_deref(), Some(REASON_TURN_IDLE_TIMEOUT));
    assert_eq!(reply.idle_timeout_secs, Some(900));
    assert_eq!(reply.status.as_deref(), Some("interrupted"));
    assert_eq!(reply.harness.as_deref(), Some("cursor-agent"));

    let log = std::fs::read_to_string(dir.path().join("mock-idle.methods.log")).expect("log");
    assert!(
        log.contains("session/cancel:"),
        "idle timeout must send session/cancel: {log}"
    );

    let snap = &runtime.threads()[0];
    assert_eq!(snap.status, "interrupted");
    let tool = snap
        .tools
        .iter()
        .find(|t| t.id == "idle-tool-1")
        .expect("idle-tool-1");
    assert_eq!(tool.status, "cancelled");

    let emitted = runtime
        .shared
        .emitted_for_test
        .lock()
        .expect("emitted")
        .clone();
    assert!(emitted.iter().any(|e| {
        e["kind"] == "tool" && e["toolId"] == "idle-tool-1" && e["status"] == "cancelled"
    }));
    let recorded = runtime
        .shared
        .recorded_for_test
        .lock()
        .expect("recorded")
        .clone();
    assert!(recorded.iter().any(|r| {
        r["activity"] == "turn_cancelled"
            && r["status"] == "cancelled"
            && r["reasonCode"] == "timeout"
    }));

    // Verify idle timeout remains fallback-eligible when a second harness is ready.
    let agy_script = write_mock_acp_harness_script(dir.path(), "mock-agy-fb", "agy_ok");
    let fb_runtime = build_mock_runtime(
        dir.path(),
        &admission.endpoint_file,
        &script,
        Some(&agy_script),
        true,
    );
    fb_runtime.set_fallback_replay_timeout(Duration::from_millis(60));
    let fb_clock = FakeTurnClock::new();
    fb_runtime.set_turn_clock(Arc::clone(&fb_clock) as Arc<dyn TurnClock>);
    fb_runtime.set_turn_watchdog_config(TurnWatchdogConfig {
        idle_timeout: Duration::from_secs(900),
        cancel_wait_timeout: Duration::from_secs(15),
        max_turn_duration: None,
        poll_interval: Duration::from_millis(5),
    });
    let fb_open = fb_runtime.open("sess.idle.fb");
    assert!(fb_open.ok);
    let fb_exec = fb_open.execution_id.expect("fb exec");
    let fb_watch = Arc::clone(&fb_runtime);
    let fb_clock_w = Arc::clone(&fb_clock);
    let fb_adv = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if fb_watch
                .threads()
                .first()
                .is_some_and(|t| t.tools.iter().any(|tool| tool.id == "idle-tool-1"))
            {
                fb_clock_w.advance(Duration::from_secs(901));
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    });
    let fb_reply = fb_runtime.prompt(&fb_exec, "Idle triggers fallback confirmation");
    fb_adv.join().expect("fb_adv");
    // Unconfirmed fallback pauses with reasonCode == "timeout" and expires to consent_required.
    assert!(!fb_reply.ok);
    assert_eq!(fb_reply.reason.as_deref(), Some("consent_required"));
    let fb_emitted = fb_runtime
        .shared
        .emitted_for_test
        .lock()
        .expect("emitted")
        .clone();
    assert!(
        fb_emitted.iter().any(|e| {
            e["kind"] == "fallback_replay_pending"
                && e["reasonCode"] == "timeout"
                && e["toHarness"] == "agy"
        }),
        "idle timeout must offer fallback replay with timeout reasonCode: {fb_emitted:?}"
    );
    assert!(runtime.shutdown(Duration::from_secs(2)));
    assert!(fb_runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn mock_ignoring_session_cancel_is_killed_after_bounded_wait_and_thread_is_reusable() {
    let dir = tempfile::tempdir().expect("tempdir");
    let admission = spawn_wp12_admission_server(dir.path());
    let script =
        write_mock_acp_harness_script(dir.path(), "mock-wedged", "ignore_cancel_once");
    let runtime = build_mock_runtime(dir.path(), &admission.endpoint_file, &script, None, false);

    let clock = FakeTurnClock::new();
    runtime.set_turn_clock(Arc::clone(&clock) as Arc<dyn TurnClock>);
    runtime.set_turn_watchdog_config(TurnWatchdogConfig {
        idle_timeout: Duration::from_secs(900),
        cancel_wait_timeout: Duration::from_secs(15),
        max_turn_duration: None,
        poll_interval: Duration::from_millis(5),
    });

    let opened = runtime.open("sess.kill.1");
    assert!(opened.ok, "{opened:?}");
    let exec_id = opened.execution_id.expect("exec id");

    let rt_watch = Arc::clone(&runtime);
    let clock_watch = Arc::clone(&clock);
    let log_path = dir.path().join("mock-wedged.methods.log");
    let driver = std::thread::spawn(move || {
        // Step 1: wait for hung-tool-1, then advance past 900s idle timeout.
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if rt_watch
                .threads()
                .first()
                .is_some_and(|t| t.tools.iter().any(|tool| tool.id == "hung-tool-1"))
            {
                clock_watch.advance(Duration::from_secs(901));
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        // Step 2: wait until session/cancel is logged, then advance past 15s cancel wait.
        let deadline2 = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline2 {
            let log = std::fs::read_to_string(&log_path).unwrap_or_default();
            if log.contains("session/cancel:") {
                clock_watch.advance(Duration::from_secs(16));
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        panic!("never observed session/cancel before kill");
    });

    let reply1 = runtime.prompt(&exec_id, "Turn that wedges on cancel");
    driver.join().expect("driver");

    assert!(!reply1.ok);
    assert_eq!(
        reply1.reason.as_deref(),
        Some(REASON_HARNESS_KILLED_AFTER_CANCEL)
    );
    assert_eq!(reply1.status.as_deref(), Some("interrupted"));
    assert!(
        !runtime.is_child_running(),
        "unresponsive child must be killed and reaped"
    );

    let snap1 = &runtime.threads()[0];
    assert_eq!(snap1.status, "interrupted");
    let hung_tool = snap1
        .tools
        .iter()
        .find(|t| t.id == "hung-tool-1")
        .expect("hung-tool-1");
    assert_eq!(hung_tool.status, "cancelled");

    // Turn 2 on the SAME thread must cleanly respawn the child, recover session, and succeed!
    let reply2 = runtime.prompt(&exec_id, "Follow-up after kill");
    assert!(
        reply2.ok,
        "thread must be reusable after cancel-then-kill: {reply2:?}"
    );
    assert_eq!(reply2.status.as_deref(), Some("waiting"));
    assert!(runtime.is_child_running());

    let snap2 = &runtime.threads()[0];
    assert_eq!(snap2.status, "waiting");
    assert!(snap2
        .messages
        .iter()
        .any(|m| m.role == "agent" && m.text.contains("recovered-turn-reply")));

    let log = std::fs::read_to_string(dir.path().join("mock-wedged.methods.log")).expect("log");
    assert!(log.contains("session/cancel:"));
    assert!(log.contains("session/load:"));
    assert_eq!(
        log.matches("initialize:").count(),
        2,
        "child must have been respawned cleanly: {log}"
    );
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn late_updates_after_cancelled_turn_are_isolated_and_leftover_tools_settled() {
    let dir = tempfile::tempdir().expect("tempdir");
    let admission = spawn_wp12_admission_server(dir.path());
    let script =
        write_mock_acp_harness_script(dir.path(), "mock-leaks", "cancel_with_late_leaks");
    let runtime = build_mock_runtime(dir.path(), &admission.endpoint_file, &script, None, false);

    let clock = FakeTurnClock::new();
    runtime.set_turn_clock(Arc::clone(&clock) as Arc<dyn TurnClock>);
    runtime.set_turn_watchdog_config(TurnWatchdogConfig {
        idle_timeout: Duration::from_secs(900),
        cancel_wait_timeout: Duration::from_secs(15),
        max_turn_duration: None,
        poll_interval: Duration::from_millis(5),
    });

    let opened = runtime.open("sess.leak.1");
    assert!(opened.ok, "{opened:?}");
    let exec_id = opened.execution_id.expect("exec id");

    // Start Turn 1 on a background thread and interrupt once t1-open is live.
    let rt_prompt = Arc::clone(&runtime);
    let exec_p = exec_id.clone();
    let prompt_handle = std::thread::spawn(move || rt_prompt.prompt(&exec_p, "Turn 1"));

    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if runtime
            .threads()
            .first()
            .is_some_and(|t| t.tools.iter().any(|tool| tool.id == "t1-open"))
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }

    let intr = runtime.interrupt(&exec_id);
    let reply1 = prompt_handle.join().expect("prompt 1");
    assert!(intr.ok, "interrupt reply: {intr:?}");
    assert_eq!(intr.status.as_deref(), Some("interrupted"));
    assert!(reply1.ok, "prompt 1 reply: {reply1:?}");
    assert_eq!(reply1.status.as_deref(), Some("interrupted"));

    // Give stdout reader a brief window to consume any late frames written right after cancel.
    std::thread::sleep(Duration::from_millis(50));

    let snap1 = &runtime.threads()[0];
    assert_eq!(snap1.status, "interrupted");
    assert!(
        !snap1.thinking_active,
        "late thought chunk must not re-activate thinking timer"
    );
    let t1_open = snap1
        .tools
        .iter()
        .find(|t| t.id == "t1-open")
        .expect("t1-open");
    assert_eq!(t1_open.status, "cancelled");
    assert!(
        !snap1.tools.iter().any(|t| t.id == "t1-late"),
        "late zombie tool must be dropped: {:?}",
        snap1.tools
    );
    assert!(
        !snap1
            .messages
            .iter()
            .any(|m| m.text.contains("LATE-MSG-LEAK") || m.text.contains("LATE-THOUGHT-LEAK")),
        "late chunks must be dropped: {:?}",
        snap1.messages
    );

    // Run Turn 2: mock also tries to inject stale t1-open running + m1-thought during Turn 2.
    let reply2 = runtime.prompt(&exec_id, "Turn 2");
    assert!(reply2.ok, "{reply2:?}");
    assert_eq!(reply2.status.as_deref(), Some("waiting"));

    let snap2 = &runtime.threads()[0];
    let t1_after = snap2
        .tools
        .iter()
        .find(|t| t.id == "t1-open")
        .expect("t1-open");
    assert_eq!(
        t1_after.status, "cancelled",
        "stale Turn 1 tool_call_update must not resurrect settled tool"
    );
    assert!(
        !snap2
            .messages
            .iter()
            .any(|m| m.text.contains("STALE-T1-THOUGHT")),
        "stale Turn 1 messageId chunk must not leak into Turn 2: {:?}",
        snap2.messages
    );
    assert!(snap2
        .messages
        .iter()
        .any(|m| m.role == "agent" && m.text == "clean-turn-2"));
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn stop_while_permission_pending_pauses_idle_aborts_permission_waits_for_end_and_skips_fallback() {
    let dir = tempfile::tempdir().expect("tempdir");
    let admission = spawn_wp12_admission_server(dir.path());
    let script =
        write_mock_acp_harness_script(dir.path(), "mock-perm-stop", "permission_then_cancel");
    let agy_script = write_mock_acp_harness_script(dir.path(), "mock-agy-never", "agy_ok");
    // Enable auto_fallback with a ready second harness to prove user Stop NEVER triggers fallback.
    let runtime = build_mock_runtime(
        dir.path(),
        &admission.endpoint_file,
        &script,
        Some(&agy_script),
        true,
    );

    let clock = FakeTurnClock::new();
    runtime.set_turn_clock(Arc::clone(&clock) as Arc<dyn TurnClock>);
    runtime.set_turn_watchdog_config(TurnWatchdogConfig {
        idle_timeout: Duration::from_secs(900),
        cancel_wait_timeout: Duration::from_secs(15),
        max_turn_duration: None,
        poll_interval: Duration::from_millis(5),
    });

    let opened = runtime.open("sess.perm.stop");
    assert!(opened.ok, "{opened:?}");
    let exec_id = opened.execution_id.expect("exec id");

    let rt_prompt = Arc::clone(&runtime);
    let exec_p = exec_id.clone();
    let prompt_handle = std::thread::spawn(move || rt_prompt.prompt(&exec_p, "Run command"));

    // Wait until permission request is pending for the operator.
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if !runtime.pending_permissions(Some(&exec_id)).is_empty() {
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(runtime.pending_permissions(Some(&exec_id)).len(), 1);

    // Advance simulated clock by 20 minutes (> 15 min idle bound) while permission is pending.
    // The idle watchdog MUST stay paused and must NOT cancel the turn!
    clock.advance(Duration::from_secs(1200));
    std::thread::sleep(Duration::from_millis(30));
    assert_eq!(
        runtime.threads()[0].status,
        "running",
        "pending permission must pause the idle watchdog"
    );
    assert_eq!(runtime.pending_permissions(Some(&exec_id)).len(), 1);

    // Now click Stop (`interrupt()`). Mock waits 60ms after session/cancel before resolving prompt.
    // `interrupt()` MUST wait until the turn actually ends (never returning early).
    let stop_started = Instant::now();
    let intr = runtime.interrupt(&exec_id);
    let stop_elapsed = stop_started.elapsed();
    let prompt_reply = prompt_handle.join().expect("prompt");

    assert!(
        stop_elapsed >= Duration::from_millis(45),
        "interrupt() must wait until prompt resolves instead of returning prematurely ({stop_elapsed:?})"
    );
    assert!(intr.ok, "{intr:?}");
    assert_eq!(intr.status.as_deref(), Some("interrupted"));
    assert!(prompt_reply.ok, "{prompt_reply:?}");
    assert_eq!(prompt_reply.status.as_deref(), Some("interrupted"));
    assert!(runtime.pending_permissions(Some(&exec_id)).is_empty());

    let snap = &runtime.threads()[0];
    assert_eq!(snap.status, "interrupted");
    let cmd_tool = snap
        .tools
        .iter()
        .find(|t| t.id == "cmd-perm-1")
        .expect("cmd-perm-1");
    assert_eq!(cmd_tool.status, "cancelled");

    let log = std::fs::read_to_string(dir.path().join("mock-perm-stop.methods.log")).expect("log");
    assert!(
        log.contains("reply:777:") && log.contains("cancelled"),
        "pending permission must be answered cancelled on Stop: {log}"
    );
    assert!(
        log.contains("session/cancel:"),
        "Stop must send session/cancel: {log}"
    );

    // User Stop must NEVER trigger auto-fallback.
    let emitted = runtime
        .shared
        .emitted_for_test
        .lock()
        .expect("emitted")
        .clone();
    assert!(
        !emitted.iter().any(|e| e["kind"] == "fallback_replay_pending"),
        "user Stop must never trigger fallback: {emitted:?}"
    );
    assert!(!dir.path().join("mock-agy-never.methods.log").exists());
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn cancel_arriving_before_prompt_line_written_queues_strictly_after_prompt() {
    let dir = tempfile::tempdir().expect("tempdir");
    let admission = spawn_wp12_admission_server(dir.path());
    let script =
        write_mock_acp_harness_script(dir.path(), "mock-qcancel", "queued_cancel_honor");
    let runtime = build_mock_runtime(dir.path(), &admission.endpoint_file, &script, None, false);

    let opened = runtime.open("sess.qcancel.1");
    assert!(opened.ok, "{opened:?}");
    let exec_id = opened.execution_id.expect("exec id");

    // Inject a pre-write hook that triggers `interrupt()` while `stage == WritingPrompt`
    // (before the `session/prompt` JSON-RPC line has been written to stdin).
    let (intr_tx, intr_rx) = mpsc::channel();
    let rt_for_hook = Arc::clone(&runtime);
    let exec_for_hook = exec_id.clone();
    *runtime
        .shared
        .before_prompt_write_hook_for_test
        .lock()
        .expect("hook") = Some(Box::new(move || {
        let rt_bg = Arc::clone(&rt_for_hook);
        let exec_bg = exec_for_hook.clone();
        std::thread::spawn(move || {
            let reply = rt_bg.interrupt(&exec_bg);
            let _ = intr_tx.send(reply);
        });
        // Wait until interrupt() has recorded its queued cancel request.
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            if rt_for_hook.has_pre_write_user_cancel(&exec_for_hook) {
                break;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
    }));

    let prompt_reply = runtime.prompt(&exec_id, "Cancel before write");
    let intr_reply = intr_rx
        .recv_timeout(Duration::from_secs(3))
        .expect("interrupt reply");

    assert!(prompt_reply.ok, "{prompt_reply:?}");
    assert_eq!(prompt_reply.status.as_deref(), Some("interrupted"));
    assert!(intr_reply.ok, "{intr_reply:?}");
    assert_eq!(intr_reply.status.as_deref(), Some("interrupted"));

    let log = std::fs::read_to_string(dir.path().join("mock-qcancel.methods.log")).expect("log");
    let prompt_pos = log.find("session/prompt:").expect("session/prompt logged");
    let cancel_pos = log.find("session/cancel:").expect("session/cancel logged");
    assert!(
        prompt_pos < cancel_pos,
        "session/cancel must be queued and written strictly AFTER session/prompt:\n{log}"
    );
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn optional_max_turn_duration_ceiling_cancels_when_explicitly_enabled() {
    let dir = tempfile::tempdir().expect("tempdir");
    let admission = spawn_wp12_admission_server(dir.path());
    let script =
        write_mock_acp_harness_script(dir.path(), "mock-ceiling", "idle_honor_cancel");
    let runtime = build_mock_runtime(dir.path(), &admission.endpoint_file, &script, None, false);

    let clock = FakeTurnClock::new();
    runtime.set_turn_clock(Arc::clone(&clock) as Arc<dyn TurnClock>);
    runtime.set_turn_watchdog_config(TurnWatchdogConfig {
        idle_timeout: Duration::from_secs(900),
        cancel_wait_timeout: Duration::from_secs(15),
        max_turn_duration: Some(Duration::from_secs(300)),
        poll_interval: Duration::from_millis(5),
    });

    let opened = runtime.open("sess.ceil.1");
    assert!(opened.ok);
    let exec_id = opened.execution_id.expect("exec id");

    let rt_watch = Arc::clone(&runtime);
    let clock_watch = Arc::clone(&clock);
    let advancer = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if rt_watch
                .threads()
                .first()
                .is_some_and(|t| t.tools.iter().any(|tool| tool.id == "idle-tool-1"))
            {
                // Advance 200 s (keeps below 900 s idle), touch activity, then advance +120 s (320 s > 300 s ceiling).
                clock_watch.advance(Duration::from_secs(200));
                rt_watch.touch_turn_activity(&rt_watch.threads()[0].execution_id);
                clock_watch.advance(Duration::from_secs(120));
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    });

    let reply = runtime.prompt(&exec_id, "Bounded ceiling test");
    advancer.join().expect("advancer");

    assert!(!reply.ok);
    assert_eq!(
        reply.reason.as_deref(),
        Some(REASON_TURN_MAX_DURATION_EXCEEDED)
    );
    assert_eq!(reply.status.as_deref(), Some("interrupted"));
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn user_stop_kill_after_unresponsive_cancel_recovers_via_session_new_and_skips_fallback() {
    let dir = tempfile::tempdir().expect("tempdir");
    let admission = spawn_wp12_admission_server(dir.path());
    // `ignore_cancel_new_only` ignores cancel on run 1 and rejects `session/load` on run 2
    // to prove recovery falls back cleanly to `session/new`.
    let script =
        write_mock_acp_harness_script(dir.path(), "mock-stop-kill", "ignore_cancel_new_only");
    let agy_script = write_mock_acp_harness_script(dir.path(), "mock-agy-skip", "agy_ok");
    let runtime = build_mock_runtime(
        dir.path(),
        &admission.endpoint_file,
        &script,
        Some(&agy_script),
        true,
    );

    let clock = FakeTurnClock::new();
    runtime.set_turn_clock(Arc::clone(&clock) as Arc<dyn TurnClock>);
    runtime.set_turn_watchdog_config(TurnWatchdogConfig {
        idle_timeout: Duration::from_secs(900),
        cancel_wait_timeout: Duration::from_secs(15),
        max_turn_duration: None,
        poll_interval: Duration::from_millis(5),
    });

    let opened = runtime.open("sess.stopkill.1");
    assert!(opened.ok);
    let exec_id = opened.execution_id.expect("exec id");

    let rt_p = Arc::clone(&runtime);
    let exec_p = exec_id.clone();
    let prompt_handle = std::thread::spawn(move || rt_p.prompt(&exec_p, "Wedged on Stop"));

    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if runtime
            .threads()
            .first()
            .is_some_and(|t| t.tools.iter().any(|tool| tool.id == "hung-tool-1"))
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }

    let rt_i = Arc::clone(&runtime);
    let exec_i = exec_id.clone();
    let intr_handle = std::thread::spawn(move || rt_i.interrupt(&exec_i));

    let log_path = dir.path().join("mock-stop-kill.methods.log");
    let deadline2 = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline2 {
        let log = std::fs::read_to_string(&log_path).unwrap_or_default();
        if log.contains("session/cancel:") {
            clock.advance(Duration::from_secs(16));
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }

    let intr_reply = intr_handle.join().expect("interrupt");
    let prompt_reply = prompt_handle.join().expect("prompt");

    assert!(!intr_reply.ok);
    assert_eq!(
        intr_reply.reason.as_deref(),
        Some(REASON_HARNESS_KILLED_AFTER_CANCEL)
    );
    assert_eq!(intr_reply.status.as_deref(), Some("interrupted"));
    assert!(!prompt_reply.ok);
    assert_eq!(
        prompt_reply.reason.as_deref(),
        Some(REASON_HARNESS_KILLED_AFTER_CANCEL)
    );
    assert!(!runtime.is_child_running());
    // User Stop kill must NEVER trigger auto-fallback.
    assert!(!dir.path().join("mock-agy-skip.methods.log").exists());

    // Next prompt recovers cleanly via `session/new` fallback when `session/load` is unsupported.
    let next_reply = runtime.prompt(&exec_id, "After stop-kill");
    assert!(next_reply.ok, "{next_reply:?}");
    assert_eq!(next_reply.status.as_deref(), Some("waiting"));
    assert!(runtime.threads()[0]
        .messages
        .iter()
        .any(|m| m.role == "agent" && m.text.contains("recovered-turn-reply")));
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn agy_92_char_tool_id_preserves_partial_title_and_isolates_late_updates_across_turns() {
    let dir = tempfile::tempdir().expect("tempdir");
    let admission = spawn_wp12_admission_server(dir.path());
    let script =
        write_mock_acp_harness_script(dir.path(), "mock-agy92", "agy_long_id_leaks");
    let runtime = build_mock_runtime(dir.path(), &admission.endpoint_file, &script, None, false);

    let opened = runtime.open("sess.agy92.1");
    assert!(opened.ok, "{opened:?}");
    let exec_id = opened.execution_id.expect("exec id");

    let rt_p = Arc::clone(&runtime);
    let exec_p = exec_id.clone();
    let prompt_handle = std::thread::spawn(move || rt_p.prompt(&exec_p, "Turn 1 agy 92-char id"));

    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if runtime
            .threads()
            .first()
            .is_some_and(|t| t.tools.iter().any(|tool| tool.id == AGY_92_CHAR_ID_1))
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }

    let intr = runtime.interrupt(&exec_id);
    let reply1 = prompt_handle.join().expect("prompt 1");
    assert!(intr.ok, "{intr:?}");
    assert_eq!(intr.status.as_deref(), Some("interrupted"));
    assert!(reply1.ok, "{reply1:?}");

    let snap1 = &runtime.threads()[0];
    assert_eq!(
        snap1.tools.len(),
        1,
        "partial update for 92-char id must merge instead of duplicating: {:?}",
        snap1.tools
    );
    assert_eq!(snap1.tools[0].id, AGY_92_CHAR_ID_1);
    assert_eq!(snap1.tools[0].title, "Edit src/lib.rs");
    assert_eq!(snap1.tools[0].status, "cancelled");
    assert_eq!(
        snap1
            .edited_files
            .iter()
            .find(|f| f.path == "src/lib.rs")
            .map(|f| f.status.as_str()),
        Some("cancelled")
    );

    // Turn 2: mock tries to resurrect Turn 1's 92-char ID as "running", then runs a second 92-char tool.
    let reply2 = runtime.prompt(&exec_id, "Turn 2 agy 92-char id");
    assert!(reply2.ok, "{reply2:?}");
    assert_eq!(reply2.status.as_deref(), Some("waiting"));

    let snap2 = &runtime.threads()[0];
    assert_eq!(
        snap2.tools.len(),
        2,
        "stale 92-char tool update must be dropped and not create a zombie row: {:?}",
        snap2.tools
    );
    let t1 = snap2
        .tools
        .iter()
        .find(|t| t.id == AGY_92_CHAR_ID_1)
        .expect("t1");
    assert_eq!(t1.status, "cancelled");
    assert_eq!(t1.title, "Edit src/lib.rs");
    let t2 = snap2
        .tools
        .iter()
        .find(|t| t.id == AGY_92_CHAR_ID_2)
        .expect("t2");
    assert_eq!(t2.title, "Edit src/main.rs");
    assert_eq!(t2.status, "completed");
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn user_stop_racing_end_turn_still_settles_open_tools_as_cancelled_and_reports_interrupted() {
    let dir = tempfile::tempdir().expect("tempdir");
    let admission = spawn_wp12_admission_server(dir.path());
    let script =
        write_mock_acp_harness_script(dir.path(), "mock-race-end", "cancel_races_end_turn");
    let runtime = build_mock_runtime(dir.path(), &admission.endpoint_file, &script, None, false);

    let opened = runtime.open("sess.race.1");
    assert!(opened.ok, "{opened:?}");
    let exec_id = opened.execution_id.expect("exec id");

    let rt_p = Arc::clone(&runtime);
    let exec_p = exec_id.clone();
    let prompt_handle = std::thread::spawn(move || rt_p.prompt(&exec_p, "Stop racing end_turn"));

    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if runtime
            .threads()
            .first()
            .is_some_and(|t| t.tools.iter().any(|tool| tool.id == "race-tool-1"))
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }

    let intr = runtime.interrupt(&exec_id);
    let reply = prompt_handle.join().expect("prompt");
    assert!(intr.ok, "{intr:?}");
    assert_eq!(
        intr.status.as_deref(),
        Some("interrupted"),
        "Stop must report interrupted even when end_turn raced in after cancel"
    );
    assert!(reply.ok, "{reply:?}");
    assert_eq!(reply.status.as_deref(), Some("interrupted"));

    let snap = &runtime.threads()[0];
    assert_eq!(snap.status, "interrupted");
    let tool = snap
        .tools
        .iter()
        .find(|t| t.id == "race-tool-1")
        .expect("race-tool-1");
    assert_eq!(
        tool.status, "cancelled",
        "open tool whose trailing update was dropped on Stop must never settle as completed"
    );
    assert_eq!(
        snap.edited_files
            .iter()
            .find(|f| f.path == "src/race.rs")
            .map(|f| f.status.as_str()),
        Some("cancelled")
    );
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn idle_child_exit_marks_recovery_and_stale_reader_generation_is_rejected() {
    let dir = tempfile::tempdir().expect("tempdir");
    let admission = spawn_wp12_admission_server(dir.path());
    let script =
        write_mock_acp_harness_script(dir.path(), "mock-idle-exit", "exit_while_idle_once");
    let runtime = build_mock_runtime(dir.path(), &admission.endpoint_file, &script, None, false);

    let opened = runtime.open("sess.idleexit.1");
    assert!(opened.ok, "{opened:?}");
    let exec_id = opened.execution_id.expect("exec id");

    // Verify stale generation frames are immediately rejected by on_line_for_generation.
    let stale_gen = {
        let rt = runtime.shared.runtime.lock().expect("runtime");
        rt.generation.saturating_sub(1)
    };
    assert!(!runtime.on_line_for_generation(
        &json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "exit_while_idle_once-sess-1",
                "update": { "sessionUpdate": "session_info_update", "title": "Stale Reader" }
            }
        })
        .to_string(),
        stale_gen
    ));
    assert_ne!(runtime.threads()[0].title, "Stale Reader");

    // Turn 1 succeeds, then child exits while idle.
    let reply1 = runtime.prompt(&exec_id, "Turn 1");
    assert!(reply1.ok, "{reply1:?}");

    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        let marked = runtime
            .shared
            .runtime
            .lock()
            .expect("runtime")
            .turn_states
            .get(&exec_id)
            .is_some_and(|ts| ts.needs_session_recovery);
        if marked && !runtime.is_child_running() {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(
        runtime
            .shared
            .runtime
            .lock()
            .expect("runtime")
            .turn_states
            .get(&exec_id)
            .is_some_and(|ts| ts.needs_session_recovery),
        "unexpected child exit while idle must mark thread for session recovery"
    );

    // Turn 2 automatically respawns and recovers via session/load instead of failing BrokenPipe.
    let reply2 = runtime.prompt(&exec_id, "Turn 2 after idle crash");
    assert!(reply2.ok, "{reply2:?}");
    assert_eq!(reply2.status.as_deref(), Some("waiting"));
    assert!(runtime.threads()[0]
        .messages
        .iter()
        .any(|m| m.role == "agent" && m.text.contains("recovered-after-idle-exit")));
    assert!(runtime.shutdown(Duration::from_secs(2)));
}

#[cfg(unix)]
#[test]
fn host_sleep_clock_jump_resets_idle_timer_without_spurious_timeout() {
    struct SleepSimulatingClock {
        millis: AtomicU64,
    }
    impl TurnClock for SleepSimulatingClock {
        fn now(&self) -> Duration {
            Duration::from_millis(self.millis.load(Ordering::SeqCst))
        }
        fn guards_host_sleep_overrun(&self) -> bool {
            true
        }
    }

    let dir = tempfile::tempdir().expect("tempdir");
    let admission = spawn_wp12_admission_server(dir.path());
    let script =
        write_mock_acp_harness_script(dir.path(), "mock-sleep-wake", "sleep_jump_then_finish");
    let runtime = build_mock_runtime(dir.path(), &admission.endpoint_file, &script, None, false);

    let clock = Arc::new(SleepSimulatingClock {
        millis: AtomicU64::new(0),
    });
    runtime.set_turn_clock(Arc::clone(&clock) as Arc<dyn TurnClock>);
    runtime.set_turn_watchdog_config(TurnWatchdogConfig {
        idle_timeout: Duration::from_secs(900),
        cancel_wait_timeout: Duration::from_secs(15),
        max_turn_duration: None,
        poll_interval: Duration::from_millis(15),
    });

    let opened = runtime.open("sess.sleep.1");
    assert!(opened.ok, "{opened:?}");
    let exec_id = opened.execution_id.expect("exec id");

    // Simulate a 20-minute OS Modern Standby clock jump during a single 15 ms poll slice.
    let rt_watch = Arc::clone(&runtime);
    let clock_watch = Arc::clone(&clock);
    let jumper = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if rt_watch
                .threads()
                .first()
                .is_some_and(|t| t.tools.iter().any(|tool| tool.id == "sleep-tool-1"))
            {
                clock_watch
                    .millis
                    .fetch_add(1_200_000, Ordering::SeqCst);
                return;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
    });

    let reply = runtime.prompt(&exec_id, "Survive OS sleep wake");
    jumper.join().expect("jumper");

    assert!(
        reply.ok,
        "single poll-slice host sleep jump must reset idle timer instead of cancelling: {reply:?}"
    );
    assert_eq!(reply.status.as_deref(), Some("waiting"));
    assert!(runtime.threads()[0]
        .messages
        .iter()
        .any(|m| m.role == "agent" && m.text.contains("survived-host-sleep")));
    assert!(runtime.shutdown(Duration::from_secs(2)));
}
