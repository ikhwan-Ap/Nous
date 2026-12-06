//! Grok Build (`grok agent stdio`) harness profile.

use super::{AuthChoice, HarnessDriver};

pub(crate) struct GrokDriver;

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
        &["agent", "--always-approve", "stdio"]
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
}
