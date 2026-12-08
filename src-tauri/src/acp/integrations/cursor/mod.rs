//! Cursor (`cursor-agent acp`) harness profile.

use super::super::protocol::clip;
use super::super::{reap_child, ConfigOptionDto, ModelChoice};
use super::{update_meta_flag, AuthChoice, HarnessDriver, PostCreateSessionOutcome};
use serde_json::{json, Value};
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

pub(crate) struct CursorDriver;

const STATUS_READ_LIMIT: usize = 2_048;

impl CursorDriver {
    /// Non-mutating login readiness.
    ///
    /// A non-empty `CURSOR_API_KEY` (after trim) is enough. Empty or whitespace
    /// is unset and falls through to `cursor-agent status`. The probe returns
    /// only `Some(true)`, `Some(false)`, or `None`; raw status bytes are dropped
    /// before return and never copied into cards, rings, or logs.
    pub(crate) fn check_signed_in_with_env(
        &self,
        binary: &Path,
        api_key: Option<&str>,
        timeout: Duration,
    ) -> Option<bool> {
        if api_key.is_some_and(|value| !value.trim().is_empty()) {
            return Some(true);
        }
        probe_cursor_status(binary, timeout)
    }
}

impl HarnessDriver for CursorDriver {
    fn kind(&self) -> &'static str {
        "cursor-agent"
    }

    fn label(&self) -> &'static str {
        "Cursor"
    }

    fn binary_names(&self) -> &'static [&'static str] {
        &["cursor-agent"]
    }

    fn spawn_args(&self) -> &'static [&'static str] {
        &["acp"]
    }

    fn choose_auth(&self, methods: &[String], _has_api_key: bool) -> AuthChoice {
        // Cursor's ACP handshake advertises `cursor_login`. The CLI uses a login
        // already stored by `cursor-agent login`, or CURSOR_API_KEY in its environment.
        // Nous never launches that login itself.
        if methods.iter().any(|method| method == "cursor_login") {
            return AuthChoice::Use("cursor_login");
        }
        if methods.iter().any(|method| method == "cached_token") {
            return AuthChoice::Use("cached_token");
        }
        if methods.is_empty() {
            return AuthChoice::Skip;
        }
        AuthChoice::Required
    }

    fn auth_hint(&self) -> &'static str {
        "NO_OPEN_BROWSER=1 cursor-agent login"
    }

    fn api_key_env(&self) -> Option<&'static str> {
        Some("CURSOR_API_KEY")
    }

    fn check_signed_in(&self, binary: &Path) -> Option<bool> {
        let env_key = std::env::var("CURSOR_API_KEY").ok();
        self.check_signed_in_with_env(binary, env_key.as_deref(), Duration::from_secs(3))
    }

    fn is_replay_update(&self, update: &Value, is_loading_session: bool) -> bool {
        // t3code sessionUpdateIsReplay reads `_meta.isReplay`. The shared default
        // also treats `_meta.replay` and the session/load window as replay.
        is_loading_session
            || update_meta_flag(update, "isReplay")
            || update_meta_flag(update, "replay")
    }

    fn post_create_session(
        &self,
        acp_session_id: &str,
        created: &Value,
        desired_model: &str,
        send_request: &mut dyn FnMut(&str, Value, Duration) -> Result<Value, String>,
    ) -> PostCreateSessionOutcome {
        let advertised_models = read_model_options(created);
        let mut config_options = super::super::parse_session_config_options(created);
        let mut clear_selected_model = false;
        let desired = desired_model.trim();
        if !desired.is_empty() && desired != "default" {
            if accept_model(desired, &advertised_models) {
                let applied = send_request(
                    "session/set_config_option",
                    json!({
                        "sessionId": acp_session_id,
                        "configId": "model",
                        "value": desired,
                    }),
                    Duration::from_secs(15),
                )
                .is_ok();
                if applied {
                    remember_model_selection(&mut config_options, desired);
                } else {
                    clear_selected_model = true;
                }
            } else {
                clear_selected_model = true;
            }
        }
        PostCreateSessionOutcome {
            advertised_models,
            config_options,
            clear_selected_model,
        }
    }
}

fn remember_model_selection(options: &mut [ConfigOptionDto], model: &str) {
    for option in options.iter_mut() {
        if option.id == "model" || option.category == "model" {
            option.current_value = Some(model.to_string());
        }
    }
}

fn read_bounded_stream<R: Read>(mut reader: R, limit: usize) -> String {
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

fn wait_for_exit(child: &mut Option<Child>, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        let Some(live) = child.as_mut() else {
            return false;
        };
        match live.try_wait() {
            Ok(Some(_)) => {
                let _ = child.take();
                return true;
            }
            Ok(None) if Instant::now() >= deadline => {
                let _ = reap_child(child, Duration::from_millis(200));
                return false;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(_) => {
                let _ = reap_child(child, Duration::from_millis(200));
                return false;
            }
        }
    }
}

/// Match explicit Cursor status phrases. Negative phrases win because
/// "not logged in" contains "logged in". Anything else is unknown (`None`).
fn classify_cursor_status(stdout: &str, stderr: &str) -> Option<bool> {
    let mut lower = String::with_capacity(stdout.len() + stderr.len() + 1);
    lower.push_str(&stdout.to_ascii_lowercase());
    lower.push('\n');
    lower.push_str(&stderr.to_ascii_lowercase());
    let verdict = if lower.contains("not logged in") || lower.contains("login required") {
        Some(false)
    } else if lower.contains("logged in") {
        Some(true)
    } else {
        None
    };
    lower.clear();
    drop(lower);
    verdict
}

fn probe_cursor_status(binary: &Path, timeout: Duration) -> Option<bool> {
    if !binary.is_file() {
        return None;
    }
    let Ok(mut child) = Command::new(binary)
        .arg("status")
        .env_remove("CURSOR_API_KEY")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    else {
        return None;
    };
    let stdout_task = child
        .stdout
        .take()
        .map(|pipe| std::thread::spawn(move || read_bounded_stream(pipe, STATUS_READ_LIMIT)));
    let stderr_task = child
        .stderr
        .take()
        .map(|pipe| std::thread::spawn(move || read_bounded_stream(pipe, STATUS_READ_LIMIT)));
    let mut slot = Some(child);
    let exited = wait_for_exit(&mut slot, timeout);
    if !exited {
        // Drop the readers without joining. A timed-out status command can
        // leave a grandchild holding the pipe, and joining would wait it out.
        drop(stdout_task);
        drop(stderr_task);
        return None;
    }
    let stdout = stdout_task
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    let stderr = stderr_task
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    let verdict = classify_cursor_status(&stdout, &stderr);
    drop(stdout);
    drop(stderr);
    verdict
}

pub(crate) fn model_id_ok(value: &str) -> bool {
    let bytes = value.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 120
        && !value.starts_with('-')
        && !value.contains("--")
        && bytes.iter().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'.' | b'_' | b'-' | b'[' | b']' | b'=' | b',')
        })
}

pub(crate) fn cursor_model_from_env() -> String {
    let configured = std::env::var("NOUS_CURSOR_MODEL").unwrap_or_default();
    if model_id_ok(&configured) {
        configured
    } else {
        String::new()
    }
}

pub(crate) fn accept_model(chosen: &str, advertised: &[ModelChoice]) -> bool {
    if chosen.is_empty() || chosen == "default" {
        return true;
    }
    model_id_ok(chosen)
        && (advertised.is_empty() || advertised.iter().any(|item| item.id == chosen))
}

pub(crate) fn read_model_options(created: &Value) -> Vec<ModelChoice> {
    let mut out: Vec<ModelChoice> = Vec::new();
    let listed = created
        .pointer("/models/availableModels")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    for item in listed.iter().take(32) {
        let Some(id) = item.get("modelId").and_then(|value| value.as_str()) else {
            continue;
        };
        if !model_id_ok(id) || out.iter().any(|choice| choice.id == id) {
            continue;
        }
        let label = item
            .get("name")
            .and_then(|value| value.as_str())
            .unwrap_or(id);
        out.push(ModelChoice {
            id: id.to_string(),
            label: clip(label, 80),
        });
    }
    if !out.is_empty() {
        return out;
    }
    let options = created
        .pointer("/configOptions")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    for option in options {
        if option.get("id").and_then(|value| value.as_str()) != Some("model") {
            continue;
        }
        let values = option
            .get("options")
            .and_then(|value| value.as_array())
            .cloned()
            .unwrap_or_default();
        for item in values.iter().take(32) {
            let Some(id) = item.get("value").and_then(|value| value.as_str()) else {
                continue;
            };
            if !model_id_ok(id) || out.iter().any(|choice| choice.id == id) {
                continue;
            }
            let label = item
                .get("name")
                .and_then(|value| value.as_str())
                .unwrap_or(id);
            out.push(ModelChoice {
                id: id.to_string(),
                label: clip(label, 80),
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::super::HarnessCard;
    use super::*;
    use serde_json::json;
    use std::ffi::OsString;
    use std::sync::{Mutex, MutexGuard};

    static CURSOR_API_KEY_ENV_LOCK: Mutex<()> = Mutex::new(());

    /// Serializes `CURSOR_API_KEY` environment mutations across tests and
    /// guarantees restoration on Drop (including unwinding panics) while the
    /// mutex is still held.
    struct CursorApiKeyEnvGuard {
        _lock: MutexGuard<'static, ()>,
        previous: Option<OsString>,
    }

    impl CursorApiKeyEnvGuard {
        fn set(value: Option<&str>) -> Self {
            let lock = CURSOR_API_KEY_ENV_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let previous = std::env::var_os("CURSOR_API_KEY");
            match value {
                Some(val) => unsafe { std::env::set_var("CURSOR_API_KEY", val) },
                None => unsafe { std::env::remove_var("CURSOR_API_KEY") },
            }
            Self {
                _lock: lock,
                previous,
            }
        }
    }

    impl Drop for CursorApiKeyEnvGuard {
        fn drop(&mut self) {
            match self.previous.take() {
                Some(val) => unsafe { std::env::set_var("CURSOR_API_KEY", val) },
                None => unsafe { std::env::remove_var("CURSOR_API_KEY") },
            }
        }
    }

    fn fixture_session() -> Value {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../src/integrations/cursor/__fixtures__/cursor-init-new.jsonl");
        let raw = std::fs::read_to_string(path).expect("cursor wire fixture");
        let line = raw
            .lines()
            .find(|line| line.contains("\"availableModes\"") && line.contains("\"configOptions\""))
            .expect("session/new result line");
        let parsed: Value = serde_json::from_str(line).expect("fixture json");
        parsed.get("result").cloned().unwrap_or(Value::Null)
    }

    #[test]
    fn cursor_model_slugs_accept_brackets_and_reject_flags() {
        let created = fixture_session();
        let advertised = read_model_options(&created);
        let expected = [
            "default[]",
            "grok-4.7[context=256k,reasoning_effort=high,fast=true]",
            "composer-2.5[fast=true]",
            "gemini-4-hydrogen[context=300k,reasoning_effort=high]",
        ];
        for id in expected {
            assert!(model_id_ok(id), "{id}");
            assert!(
                advertised.iter().any(|choice| choice.id == id),
                "missing {id}"
            );
            assert!(accept_model(id, &advertised), "{id}");
        }
        assert!(!model_id_ok("has space"));
        assert!(!model_id_ok("composer-2.5[fast = true]"));
        assert!(!model_id_ok("--dangerously-skip-permissions"));
        assert!(!model_id_ok("composer-2.5[fast=true] --flag"));
        assert!(!model_id_ok("model--flag"));
        assert!(!model_id_ok("-fast"));
        assert!(!model_id_ok("line\nbreak"));
        assert!(!model_id_ok("tab\tchar"));
        assert!(!model_id_ok(&"a".repeat(121)));
        assert!(!accept_model("has space", &advertised));
        assert!(!accept_model("--flag", &advertised));
        assert!(!accept_model("not-advertised[]", &advertised));
    }

    #[test]
    fn cursor_post_create_session_populates_modes_and_config_options() {
        let created = fixture_session();
        let mut calls: Vec<(String, Value)> = Vec::new();
        let outcome = CursorDriver.post_create_session(
            "sess-1",
            &created,
            "composer-2.5[fast=true]",
            &mut |method, params, _timeout| {
                calls.push((method.to_string(), params));
                Ok(json!({}))
            },
        );
        assert!(outcome.advertised_models.len() >= 10);
        assert!(outcome
            .advertised_models
            .iter()
            .any(|choice| choice.id == "default[]"));
        let mode = outcome
            .config_options
            .iter()
            .find(|option| option.id == "mode")
            .expect("mode option");
        assert_eq!(mode.current_value.as_deref(), Some("agent"));
        let mode_ids: Vec<&str> = mode
            .options
            .iter()
            .map(|choice| choice.id.as_str())
            .collect();
        assert_eq!(mode_ids, ["agent", "plan", "ask"]);
        let model = outcome
            .config_options
            .iter()
            .find(|option| option.id == "model")
            .expect("model option");
        assert_eq!(
            model.current_value.as_deref(),
            Some("composer-2.5[fast=true]")
        );
        assert!(model.options.iter().any(|choice| choice.id == "default[]"));
        assert!(!outcome.clear_selected_model);
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "session/set_config_option");
        assert_eq!(calls[0].1["configId"], "model");
        assert_eq!(calls[0].1["value"], "composer-2.5[fast=true]");

        let mut rejected_calls = 0usize;
        let rejected = CursorDriver.post_create_session(
            "sess-1",
            &created,
            "--dangerously-skip-permissions",
            &mut |_, _, _| {
                rejected_calls += 1;
                Ok(json!({}))
            },
        );
        assert_eq!(rejected_calls, 0);
        assert!(rejected.clear_selected_model);
        assert!(rejected
            .config_options
            .iter()
            .any(|option| option.id == "mode"));
    }

    #[test]
    fn cursor_replay_override_honors_loading_window_and_t3_is_replay() {
        let plain = json!({ "sessionUpdate": "plan" });
        assert!(!CursorDriver.is_replay_update(&plain, false));
        assert!(CursorDriver.is_replay_update(&plain, true));
        let t3 = json!({ "_meta": { "isReplay": true }, "sessionUpdate": "tool_call_update" });
        assert!(CursorDriver.is_replay_update(&t3, false));
        let flagged = json!({ "_meta": { "replay": true }, "sessionUpdate": "plan" });
        assert!(CursorDriver.is_replay_update(&flagged, false));
        let negative = json!({ "_meta": { "isReplay": false, "replay": false } });
        assert!(!CursorDriver.is_replay_update(&negative, false));
    }

    #[test]
    fn empty_cursor_api_key_does_not_count_as_signed_in() {
        let missing = Path::new("/nonexistent/mock-cursor-agent");
        assert_eq!(
            CursorDriver.check_signed_in_with_env(missing, Some(""), Duration::from_millis(50)),
            None
        );
        assert_eq!(
            CursorDriver.check_signed_in_with_env(
                missing,
                Some("   \t\n"),
                Duration::from_millis(50)
            ),
            None
        );
        assert_eq!(
            CursorDriver.check_signed_in_with_env(missing, None, Duration::from_millis(50)),
            None
        );
        assert_ne!(
            CursorDriver.check_signed_in_with_env(missing, Some(""), Duration::from_millis(50)),
            Some(true)
        );
        let started = Instant::now();
        assert_eq!(
            CursorDriver.check_signed_in_with_env(
                missing,
                Some("cursor-test-key"),
                Duration::from_secs(3)
            ),
            Some(true)
        );
        assert!(started.elapsed() < Duration::from_millis(200));
    }

    #[cfg(unix)]
    #[test]
    fn check_signed_in_classifies_logged_in_without_retaining_account_text() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().expect("tempdir");
        let write_script = |name: &str, body: &str| {
            let path = dir.path().join(name);
            std::fs::write(&path, body).expect("write script");
            let mut perms = std::fs::metadata(&path).expect("meta").permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&path, perms).expect("chmod");
            path
        };

        let account_line = "Logged in as user@example.com";
        let authed = write_script(
            "cursor-agent",
            &format!("#!/bin/sh\necho '{account_line}'\nexit 0\n"),
        );
        let signed_in =
            CursorDriver.check_signed_in_with_env(&authed, None, Duration::from_secs(2));
        assert_eq!(signed_in, Some(true));
        {
            let _env_lock = CURSOR_API_KEY_ENV_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if std::env::var("CURSOR_API_KEY")
                .ok()
                .filter(|value| !value.trim().is_empty())
                .is_none()
            {
                assert_eq!(CursorDriver.check_signed_in(&authed), Some(true));
            }
        }
        let card = HarnessCard {
            kind: CursorDriver.kind().to_string(),
            label: CursorDriver.label().to_string(),
            installed: true,
            version: String::new(),
            signed_in,
            auth_hint: CursorDriver.auth_hint().to_string(),
        };
        let rendered = format!(
            "{card:?} {signed_in:?} {} {:?}",
            serde_json::to_string(&card).expect("card json"),
            CursorDriver.spawn_args()
        );
        assert!(!rendered.contains("user@example.com"));
        assert!(!rendered.contains('@'));
        assert!(!rendered.to_ascii_lowercase().contains("logged in as"));

        let logged_out = write_script(
            "cursor-out",
            "#!/bin/sh\necho 'Not logged in'\necho 'user@example.com' >&2\nexit 1\n",
        );
        assert_eq!(
            CursorDriver.check_signed_in_with_env(&logged_out, Some(""), Duration::from_secs(2)),
            Some(false)
        );
        assert_eq!(
            CursorDriver.check_signed_in_with_env(&logged_out, Some("   "), Duration::from_secs(2)),
            Some(false)
        );
        let required = write_script(
            "cursor-required",
            "#!/bin/sh\necho 'Login required'\nexit 1\n",
        );
        assert_eq!(
            CursorDriver.check_signed_in_with_env(&required, None, Duration::from_secs(2)),
            Some(false)
        );
        let unknown = write_script("cursor-unknown", "#!/bin/sh\necho 'status ok'\nexit 0\n");
        assert_eq!(
            CursorDriver.check_signed_in_with_env(&unknown, None, Duration::from_secs(2)),
            None
        );

        let slow = write_script("cursor-slow", "#!/bin/sh\nsleep 5\n");
        let started = Instant::now();
        assert_eq!(
            CursorDriver.check_signed_in_with_env(&slow, None, Duration::from_millis(80)),
            None
        );
        assert!(started.elapsed() < Duration::from_secs(1));

        let hang = write_script("cursor-hang", "#!/bin/sh\nsleep 30\necho 'Not logged in'\n");
        let started = Instant::now();
        assert_eq!(
            CursorDriver.check_signed_in_with_env(
                &hang,
                Some("cursor-test-key"),
                Duration::from_secs(3)
            ),
            Some(true)
        );
        assert!(
            started.elapsed() < Duration::from_millis(200),
            "a non-empty key must not spawn status"
        );

        let blank_env = write_script(
            "cursor-blank-env",
            "#!/bin/sh\nif [ -n \"${CURSOR_API_KEY+x}\" ]; then echo 'login required'; exit 1; fi\necho 'Logged in'\nexit 0\n",
        );
        let (stripped, stripped_public) = {
            let _env_guard = CursorApiKeyEnvGuard::set(Some("   "));
            let stripped = CursorDriver.check_signed_in_with_env(
                &blank_env,
                Some("   "),
                Duration::from_secs(2),
            );
            let stripped_public = CursorDriver.check_signed_in(&blank_env);
            (stripped, stripped_public)
        };
        assert_eq!(stripped, Some(true));
        assert_eq!(stripped_public, Some(true));
    }

    #[test]
    fn cursor_api_key_env_guard_restores_on_drop_and_panic_unwind() {
        // Capture baseline under the mutex, mutate to whitespace (which is treated
        // as unset by credential resolution so unrelated tests are unaffected), and
        // confirm restoration on both normal drop and panic unwind.
        let baseline = {
            let _lock = CURSOR_API_KEY_ENV_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            std::env::var_os("CURSOR_API_KEY")
        };

        {
            let _guard = CursorApiKeyEnvGuard::set(Some("   "));
            assert_eq!(
                std::env::var_os("CURSOR_API_KEY").as_deref(),
                Some(std::ffi::OsStr::new("   "))
            );
        }
        {
            let _lock = CURSOR_API_KEY_ENV_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            assert_eq!(std::env::var_os("CURSOR_API_KEY"), baseline);
        }

        {
            let _guard = CursorApiKeyEnvGuard::set(None);
            assert_eq!(std::env::var_os("CURSOR_API_KEY"), None);
        }
        {
            let _lock = CURSOR_API_KEY_ENV_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            assert_eq!(std::env::var_os("CURSOR_API_KEY"), baseline);
        }

        let caught = std::panic::catch_unwind(|| {
            let _guard = CursorApiKeyEnvGuard::set(Some("\t"));
            assert_eq!(
                std::env::var_os("CURSOR_API_KEY").as_deref(),
                Some(std::ffi::OsStr::new("\t"))
            );
            panic!("simulated test failure while CURSOR_API_KEY mutated");
        });
        assert!(caught.is_err());

        {
            let _lock = CURSOR_API_KEY_ENV_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            assert_eq!(std::env::var_os("CURSOR_API_KEY"), baseline);
        }
    }
}
