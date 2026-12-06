//! Antigravity (`agy acp`) minimal harness profile for WP-01.
//!
//! Live `configOptions` switching, API key preference, and K5 context delivery
//! belong to WP-02. This profile owns only binary discovery, cached-login auth
//! method selection, and the unauthenticated hint.

use super::{AuthChoice, HarnessDriver};

pub(crate) struct AgyDriver;

impl HarnessDriver for AgyDriver {
    fn kind(&self) -> &'static str {
        "agy"
    }

    fn label(&self) -> &'static str {
        "Antigravity"
    }

    fn binary_names(&self) -> &'static [&'static str] {
        &["agy"]
    }

    fn spawn_args(&self) -> &'static [&'static str] {
        &["acp"]
    }

    fn choose_auth(&self, methods: &[String], _has_api_key: bool) -> AuthChoice {
        // Antigravity's cached Google login. The binary reads its own store;
        // Nous never opens credential files or launches interactive login.
        for method in ["oauth-personal", "oauth-business", "agent-platform"] {
            if methods.iter().any(|candidate| candidate == method) {
                return AuthChoice::Use(method);
            }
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
        "agy acp --login"
    }

    fn api_key_env(&self) -> Option<&'static str> {
        None
    }
}
