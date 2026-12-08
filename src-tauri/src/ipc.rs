//! The Tauri IPC boundary.
//!
//! Tauri IPC is local app transport, not automatic trust. A webview that
//! navigated somewhere unexpected is still a webview, and it would reach these
//! commands the same way the operator window does. Only the local operator
//! window on the bundled origin (or explicitly configured dev origin) is
//! allowed to call host commands.

/// The one window label allowed to invoke operator host commands.
///
/// Declared here rather than read from configuration: a capability that can be
/// widened by editing a config file is not much of a capability.
pub const OPERATOR_WINDOW_LABEL: &str = "operator";

/// Only bundled content (or the explicitly configured development origin).
/// Both navigation and the command caller check use this rule.
pub fn allows_navigation(url: &tauri::Url, dev_url: Option<&tauri::Url>) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let packaged = matches!(
        (url.scheme(), url.host_str(), url.port()),
        ("http", Some("tauri.localhost"), None) | ("tauri", Some("localhost"), None)
    );
    packaged
        || dev_url.is_some_and(|dev| {
            matches!(url.scheme(), "http" | "https") && url.origin() == dev.origin()
        })
}

/// Everything the IPC layer needs to verify the calling window without
/// depending on Tauri itself.
pub struct CallerContext<'a> {
    /// The label of the window that issued the call.
    pub window_label: &'a str,
}

impl CallerContext<'_> {
    pub fn is_operator_window(&self) -> bool {
        self.window_label == OPERATOR_WINDOW_LABEL
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn operator() -> CallerContext<'static> {
        CallerContext {
            window_label: OPERATOR_WINDOW_LABEL,
        }
    }

    #[test]
    fn navigation_stays_on_the_packaged_origin() {
        for allowed in ["http://tauri.localhost/", "http://tauri.localhost/work"] {
            assert!(allows_navigation(
                &tauri::Url::parse(allowed).unwrap(),
                None
            ));
        }
        for denied in [
            "https://example.com",
            "http://127.0.0.1:4501",
            "http://tauri.localhost:1234",
            "http://tauri.localhost.evil.test",
            "http://user@tauri.localhost/",
            "file:///C:/test.html",
            "data:text/html,test",
            "about:blank",
            "javascript:alert(1)",
        ] {
            assert!(
                !allows_navigation(&tauri::Url::parse(denied).unwrap(), None),
                "{denied}"
            );
        }
    }

    #[test]
    fn dev_navigation_requires_the_explicit_configured_origin() {
        let dev = tauri::Url::parse("http://localhost:4501").unwrap();
        assert!(allows_navigation(&dev, Some(&dev)));
        assert!(!allows_navigation(&dev, None));
        assert!(!allows_navigation(
            &tauri::Url::parse("http://localhost:4502").unwrap(),
            Some(&dev)
        ));
    }

    #[test]
    fn the_window_label_is_matched_exactly() {
        for label in ["Operator", "operator ", " operator", "operator2", ""] {
            let caller = CallerContext {
                window_label: label,
            };
            assert!(
                !caller.is_operator_window(),
                "{label:?} must not pass as the operator window"
            );
        }
        assert!(operator().is_operator_window());
    }
}
