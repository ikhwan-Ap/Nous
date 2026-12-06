//! Cursor (`cursor-agent acp`) harness profile.

use super::super::protocol::clip;
use super::super::ModelChoice;
use super::{AuthChoice, HarnessDriver, PostCreateSessionOutcome};
use serde_json::{json, Value};
use std::time::Duration;

pub(crate) struct CursorDriver;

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

    fn post_create_session(
        &self,
        acp_session_id: &str,
        created: &Value,
        desired_model: &str,
        send_request: &mut dyn FnMut(&str, Value, Duration) -> Result<Value, String>,
    ) -> PostCreateSessionOutcome {
        let options = read_model_options(created);
        let mut clear_selected_model = false;
        if !desired_model.is_empty() && accept_model(desired_model, &options) {
            let applied = send_request(
                "session/set_config_option",
                json!({
                    "sessionId": acp_session_id,
                    "configId": "model",
                    "value": desired_model,
                }),
                Duration::from_secs(15),
            )
            .is_ok();
            if !applied {
                clear_selected_model = true;
            }
        } else if !desired_model.is_empty() {
            clear_selected_model = true;
        }
        PostCreateSessionOutcome {
            advertised_models: options,
            config_options: Vec::new(),
            clear_selected_model,
        }
    }
}

pub(crate) fn model_id_ok(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'.' || byte == b'_' || byte == b'-')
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
    let mut out = Vec::new();
    let listed = created
        .pointer("/models/availableModels")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    for item in listed.iter().take(32) {
        let Some(id) = item.get("modelId").and_then(|value| value.as_str()) else {
            continue;
        };
        if !model_id_ok(id) {
            continue;
        }
        let label = item.get("name").and_then(|value| value.as_str()).unwrap_or(id);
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
            if !model_id_ok(id) {
                continue;
            }
            let label = item.get("name").and_then(|value| value.as_str()).unwrap_or(id);
            out.push(ModelChoice {
                id: id.to_string(),
                label: clip(label, 80),
            });
        }
    }
    out
}
