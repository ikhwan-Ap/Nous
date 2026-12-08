//! Grok Build (`grok agent stdio`) harness profile.

pub(crate) mod xai_ext;

use super::super::protocol::clip;
use super::super::{ConfigOptionChoiceDto, ConfigOptionDto, ModelChoice};
use super::{AuthChoice, HarnessDriver, PostCreateSessionOutcome};
use serde_json::{json, Value};
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

pub(crate) struct GrokDriver;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum StatusProbe {
    SignedIn,
    SignedOut,
    Unavailable,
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

fn wait_with_timeout(child: &mut Child, deadline: Instant) -> Option<ExitStatus> {
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn classify_status_output(status: ExitStatus, combined: &str) -> StatusProbe {
    let lower = combined.to_ascii_lowercase();
    if lower.contains("not logged in")
        || lower.contains("logged out")
        || lower.contains("unauthenticated")
        || lower.contains("not authenticated")
        || lower.contains("auth required")
        || lower.contains("authentication required")
        || lower.contains("sign in required")
        || lower.contains("no credentials")
        || lower.contains("missing api key")
    {
        return StatusProbe::SignedOut;
    }
    if !status.success()
        && (lower.contains("unknown command")
            || lower.contains("unrecognized")
            || lower.contains("unknown subcommand")
            || lower.contains("invalid option")
            || lower.contains("usage:")
            || lower.trim().is_empty())
    {
        return StatusProbe::Unavailable;
    }
    if lower.contains("authenticated")
        || lower.contains("logged in")
        || lower.contains("signed in")
        || lower.contains("\"authenticated\":true")
        || lower.contains("\"loggedin\":true")
    {
        return StatusProbe::SignedIn;
    }
    if status.success() {
        return StatusProbe::Unavailable;
    }
    StatusProbe::SignedOut
}

fn probe_status_subcommand(binary: &Path, args: &[&str], deadline: Instant) -> StatusProbe {
    if Instant::now() >= deadline {
        return StatusProbe::Unavailable;
    }
    let Ok(mut child) = Command::new(binary)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    else {
        return StatusProbe::Unavailable;
    };

    let stdout_handle = child
        .stdout
        .take()
        .map(|s| std::thread::spawn(move || read_bounded_stream(s, 4096)));
    let stderr_handle = child
        .stderr
        .take()
        .map(|s| std::thread::spawn(move || read_bounded_stream(s, 4096)));

    let Some(status) = wait_with_timeout(&mut child, deadline) else {
        drop(stdout_handle);
        drop(stderr_handle);
        return StatusProbe::Unavailable;
    };

    let out = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let err = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let combined = format!("{out}\n{err}");
    classify_status_output(status, &combined)
}

pub(crate) fn grok_model_id_ok(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && !value.starts_with('-')
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'.' | b'_' | b'-' | b':' | b'/' | b'[' | b']' | b'=' | b',')
        })
}

pub(crate) fn grok_model_from_env() -> String {
    let configured = std::env::var("NOUS_GROK_MODEL").unwrap_or_default();
    let trimmed = configured.trim();
    if grok_model_id_ok(trimmed) {
        trimmed.to_string()
    } else {
        String::new()
    }
}

pub(crate) fn accept_grok_model(chosen: &str, advertised: &[ModelChoice]) -> bool {
    if chosen.is_empty() || chosen == "default" {
        return true;
    }
    grok_model_id_ok(chosen)
        && (advertised.is_empty() || advertised.iter().any(|item| item.id == chosen))
}

pub(crate) fn read_grok_config_options(created: &Value) -> Vec<ConfigOptionDto> {
    let Some(items) = created
        .get("configOptions")
        .and_then(|value| value.as_array())
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items.iter().take(16) {
        let Some(id) = item
            .get("id")
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 80)
        else {
            continue;
        };
        let label = item
            .get("name")
            .or_else(|| item.get("label"))
            .and_then(|value| value.as_str())
            .unwrap_or(id);
        let category = item
            .get("category")
            .and_then(|value| value.as_str())
            .unwrap_or("other");
        let kind = item
            .get("type")
            .and_then(|value| value.as_str())
            .unwrap_or("select");
        let current_value = item
            .get("currentValue")
            .and_then(|value| value.as_str())
            .map(|s| clip(s.trim(), 120))
            .filter(|s| !s.is_empty());
        let choices = item
            .get("options")
            .and_then(|value| value.as_array())
            .map(|opts| {
                opts.iter()
                    .take(32)
                    .filter_map(|opt| {
                        let value = opt
                            .get("value")
                            .or_else(|| opt.get("id"))
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty() && s.len() <= 120)?;
                        let opt_label = opt
                            .get("name")
                            .or_else(|| opt.get("label"))
                            .and_then(|v| v.as_str())
                            .unwrap_or(value);
                        Some(ConfigOptionChoiceDto {
                            id: value.to_string(),
                            label: clip(opt_label, 80),
                            description: None,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.push(ConfigOptionDto {
            id: id.to_string(),
            label: clip(label, 80),
            category: clip(category, 40),
            kind: clip(kind, 40),
            current_value,
            options: choices,
        });
    }
    out
}

pub(crate) fn read_grok_models(created: &Value) -> Vec<ModelChoice> {
    let mut out = Vec::new();
    let listed = created
        .pointer("/models/availableModels")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    for item in listed.iter().take(32) {
        let Some(id) = item
            .get("modelId")
            .or_else(|| item.get("id"))
            .and_then(|value| value.as_str())
            .map(str::trim)
        else {
            continue;
        };
        if !grok_model_id_ok(id) || out.iter().any(|choice: &ModelChoice| choice.id == id) {
            continue;
        }
        let label = item
            .get("name")
            .or_else(|| item.get("label"))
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
    for option in read_grok_config_options(created) {
        if option.id != "model" && option.category != "model" {
            continue;
        }
        for choice in option.options.into_iter().take(32) {
            if grok_model_id_ok(&choice.id) && !out.iter().any(|item| item.id == choice.id) {
                out.push(ModelChoice {
                    id: choice.id,
                    label: choice.label,
                });
            }
        }
    }
    out
}

impl GrokDriver {
    pub(crate) fn check_signed_in_with_env(
        &self,
        binary: &Path,
        api_key: Option<&str>,
        timeout: Duration,
    ) -> Option<bool> {
        // Dissent Mitigation 1: empty or whitespace env var is unset and never shadows CLI auth.
        if api_key.is_some_and(|val| !val.trim().is_empty()) {
            return Some(true);
        }
        if !binary.is_file() {
            return None;
        }
        let deadline = Instant::now() + timeout;
        match probe_status_subcommand(binary, &["auth", "status"], deadline) {
            StatusProbe::SignedIn => Some(true),
            StatusProbe::SignedOut => Some(false),
            StatusProbe::Unavailable => {
                match probe_status_subcommand(binary, &["status"], deadline) {
                    StatusProbe::SignedIn => Some(true),
                    StatusProbe::SignedOut => Some(false),
                    StatusProbe::Unavailable => None,
                }
            }
        }
    }
}

impl HarnessDriver for GrokDriver {
    fn kind(&self) -> &'static str {
        "grok-build"
    }

    fn label(&self) -> &'static str {
        "Grok Build"
    }

    fn binary_names(&self) -> &'static [&'static str] {
        &["grok"]
    }

    fn spawn_args(&self) -> &'static [&'static str] {
        &["agent", "stdio"]
    }

    fn choose_auth(&self, methods: &[String], has_api_key: bool) -> AuthChoice {
        if has_api_key && methods.iter().any(|method| method == "xai.api_key") {
            return AuthChoice::Use("xai.api_key");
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
        "grok login --device-auth"
    }

    fn api_key_env(&self) -> Option<&'static str> {
        Some("XAI_API_KEY")
    }

    fn check_signed_in(&self, binary: &Path) -> Option<bool> {
        let env_key = std::env::var("XAI_API_KEY").ok();
        self.check_signed_in_with_env(binary, env_key.as_deref(), Duration::from_secs(3))
    }

    fn post_create_session(
        &self,
        acp_session_id: &str,
        created: &Value,
        desired_model: &str,
        send_request: &mut dyn FnMut(&str, Value, Duration) -> Result<Value, String>,
    ) -> PostCreateSessionOutcome {
        let advertised_models = read_grok_models(created);
        let mut config_options = read_grok_config_options(created);
        let mut clear_selected_model = false;
        let desired = desired_model.trim();
        if !desired.is_empty() && desired != "default" {
            if accept_grok_model(desired, &advertised_models) {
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
                    for opt in &mut config_options {
                        if opt.id == "model" || opt.category == "model" {
                            opt.current_value = Some(desired.to_string());
                        }
                    }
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

#[cfg(test)]
mod tests;

#[cfg(test)]
mod driver_tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn grok_spawn_args_drops_always_approve_and_forbids_login() {
        let args = GrokDriver.spawn_args();
        assert_eq!(args, &["agent", "stdio"]);
        assert!(!args.contains(&"--always-approve"));
        assert!(!args
            .iter()
            .any(|arg| arg.to_ascii_lowercase().contains("login")));
    }

    #[test]
    fn grok_choose_auth_and_empty_env_non_shadowing() {
        let methods = vec!["cached_token".into(), "xai.api_key".into()];
        assert_eq!(
            GrokDriver.choose_auth(&methods, true),
            AuthChoice::Use("xai.api_key")
        );
        assert_eq!(
            GrokDriver.choose_auth(&methods, false),
            AuthChoice::Use("cached_token")
        );
        assert_eq!(GrokDriver.choose_auth(&[], false), AuthChoice::Skip);
        assert_eq!(
            GrokDriver.choose_auth(&["other".into()], true),
            AuthChoice::Required
        );

        let missing_bin = Path::new("/nonexistent/mock-grok-binary");
        assert_eq!(
            GrokDriver.check_signed_in_with_env(
                missing_bin,
                Some("xai-fake-key-for-unit-test"),
                Duration::from_millis(50)
            ),
            Some(true)
        );
        assert_eq!(
            GrokDriver.check_signed_in_with_env(
                missing_bin,
                Some(""),
                Duration::from_millis(50)
            ),
            None
        );
        assert_eq!(
            GrokDriver.check_signed_in_with_env(
                missing_bin,
                Some("   \t\n"),
                Duration::from_millis(50)
            ),
            None
        );
        assert_eq!(
            GrokDriver.check_signed_in_with_env(missing_bin, None, Duration::from_millis(50)),
            None
        );
    }

    #[cfg(unix)]
    #[test]
    fn grok_check_signed_in_probes_status_boundedly_and_discards_raw_text() {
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

        let authed = write_script(
            "grok-authed",
            "#!/bin/sh\necho 'Authenticated user@example.test tok-raw-account'\nexit 0\n",
        );
        assert_eq!(
            GrokDriver.check_signed_in_with_env(&authed, None, Duration::from_secs(2)),
            Some(true)
        );

        let logged_out = write_script(
            "grok-out",
            "#!/bin/sh\necho 'Not logged in'\nexit 1\n",
        );
        assert_eq!(
            GrokDriver.check_signed_in_with_env(&logged_out, None, Duration::from_secs(2)),
            Some(false)
        );

        let fallback_status = write_script(
            "grok-fallback",
            "#!/bin/sh\nif [ \"$1\" = \"auth\" ]; then echo 'unknown command auth' >&2; exit 2; fi\necho 'Signed in as dev'\nexit 0\n",
        );
        assert_eq!(
            GrokDriver.check_signed_in_with_env(&fallback_status, None, Duration::from_secs(2)),
            Some(true)
        );

        let unavailable = write_script(
            "grok-unknown",
            "#!/bin/sh\necho 'unknown command' >&2\nexit 2\n",
        );
        assert_eq!(
            GrokDriver.check_signed_in_with_env(&unavailable, None, Duration::from_secs(2)),
            None
        );

        let slow = write_script("grok-slow", "#!/bin/sh\nsleep 5\n");
        let started = std::time::Instant::now();
        assert_eq!(
            GrokDriver.check_signed_in_with_env(&slow, None, Duration::from_millis(80)),
            None
        );
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn grok_post_create_session_parses_models_and_config_options() {
        let created = json!({
            "sessionId": "grok-s1",
            "models": {
                "currentModelId": "grok-3-mini",
                "availableModels": [
                    { "modelId": "grok-3-mini", "name": "Grok 3 Mini" },
                    { "modelId": "grok-4", "name": "Grok 4" }
                ]
            },
            "configOptions": [
                {
                    "id": "model",
                    "name": "Model",
                    "category": "model",
                    "type": "select",
                    "currentValue": "grok-3-mini",
                    "options": [
                        { "value": "grok-3-mini", "name": "Grok 3 Mini" },
                        { "value": "grok-4", "name": "Grok 4" }
                    ]
                }
            ]
        });
        let mut calls: Vec<(String, Value)> = Vec::new();
        let outcome = GrokDriver.post_create_session(
            "grok-s1",
            &created,
            "grok-4",
            &mut |method, params, _timeout| {
                calls.push((method.to_string(), params));
                Ok(json!({}))
            },
        );
        assert_eq!(outcome.advertised_models.len(), 2);
        assert_eq!(outcome.config_options.len(), 1);
        assert_eq!(outcome.config_options[0].current_value.as_deref(), Some("grok-4"));
        assert!(!outcome.clear_selected_model);
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "session/set_config_option");
        assert_eq!(calls[0].1["configId"], "model");
        assert_eq!(calls[0].1["value"], "grok-4");

        // Unadvertised desired model must not be sent (Decision 7).
        let mut unadvertised_calls = 0usize;
        let rejected = GrokDriver.post_create_session(
            "grok-s1",
            &created,
            "invented-model",
            &mut |_, _, _| {
                unadvertised_calls += 1;
                Ok(json!({}))
            },
        );
        assert_eq!(unadvertised_calls, 0);
        assert!(rejected.clear_selected_model);
    }
}
