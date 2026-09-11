//! The Tauri IPC boundary.
//!
//! Tauri IPC is local app transport, not automatic trust. A webview that
//! navigated somewhere unexpected is still a webview, and it would reach these
//! commands the same way the operator window does. So the window label is
//! checked before the host epoch, and before anything that could reveal which
//! executions exist.
//!
//! This module holds no policy of its own. It resolves who is calling, then
//! hands the request to [`crate::host::Host`], which owns the ordering. Adding
//! a decision here would create a second place where the contract lives.

use crate::contract::{Refusal, Request, Response};
use crate::host::{AdmissionAuthority, Host, ProcessTransport};

/// The one window label allowed to drive owned processes.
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

/// Everything the IPC layer needs to answer a call, without depending on Tauri
/// itself. Keeping the signature framework-free is what lets the authorization
/// rule be tested without spawning a webview.
pub struct CallerContext<'a> {
    /// The label of the window that issued the call.
    pub window_label: &'a str,
}

impl CallerContext<'_> {
    pub fn is_operator_window(&self) -> bool {
        self.window_label == OPERATOR_WINDOW_LABEL
    }
}

/// Route one IPC call.
///
/// Returns the closed [`Response`] envelope in every case, including refusal:
/// a caller must not be able to distinguish "refused" from "crashed" by whether
/// it got a structured answer.
pub fn dispatch(
    caller: &CallerContext<'_>,
    host: &mut Host,
    req: &Request,
    authority: &mut dyn AdmissionAuthority,
    transport: &mut dyn ProcessTransport,
) -> Response {
    if req.contract_version != crate::contract::CONTRACT_VERSION {
        return Response::rejected(req, Refusal::UnsupportedVersion);
    }
    if !caller.is_operator_window() {
        // Refused before the ledger, before the epoch check, and before any
        // identity lookup. An unauthorized window learns only that it is
        // unauthorized.
        return Response::rejected(req, Refusal::UnauthorizedWindow);
    }
    host.handle(req, authority, transport)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::{
        HostControlIdentity, Operation, OperationBody, Phase, Status, CONTRACT_VERSION,
    };
    use uuid::Uuid;

    #[derive(Default)]
    struct SpyTransport {
        spawns: usize,
        inputs: usize,
    }

    impl ProcessTransport for SpyTransport {
        fn spawn(
            &mut self,
            _: &HostControlIdentity,
            _: Option<&std::path::Path>,
        ) -> Result<(u32, u64), Refusal> {
            self.spawns += 1;
            Ok((4242, 1))
        }
        fn write_input(&mut self, _: &HostControlIdentity, _: &str) -> Result<(), Refusal> {
            self.inputs += 1;
            Ok(())
        }
        fn request_interrupt(&mut self, _: &HostControlIdentity) -> Result<(), Refusal> {
            Ok(())
        }
        fn resize(&mut self, _: &HostControlIdentity, _: u32, _: u32) -> Result<(), Refusal> {
            Ok(())
        }
        fn request_close(&mut self, _: &HostControlIdentity) -> Result<(), Refusal> {
            Ok(())
        }
    }

    struct Admits;
    impl AdmissionAuthority for Admits {
        fn resolve_start(
            &mut self,
            _: &HostControlIdentity,
        ) -> Result<Option<std::path::PathBuf>, Refusal> {
            Ok(None)
        }
        fn resolve_resume(&mut self, _: &HostControlIdentity) -> Result<String, Refusal> {
            Ok("s".into())
        }
    }

    fn request(host: &Host, op: Operation, body: OperationBody) -> Request {
        Request {
            contract_version: CONTRACT_VERSION.into(),
            request_id: Uuid::new_v4(),
            host_epoch: host.epoch(),
            operation: op,
            identity: HostControlIdentity {
                project_id: "nous".into(),
                session_id: "s1".into(),
                execution_id: "e1".into(),
            },
            body,
        }
    }

    fn operator() -> CallerContext<'static> {
        CallerContext {
            window_label: OPERATOR_WINDOW_LABEL,
        }
    }

    #[test]
    fn the_operator_window_can_drive_its_own_process() {
        let mut host = Host::new(Uuid::new_v4());
        host.authorize_window();
        let mut t = SpyTransport::default();

        let req = request(&host, Operation::Start, OperationBody::Empty {});
        let res = dispatch(&operator(), &mut host, &req, &mut Admits, &mut t);

        assert_eq!(res.status, Status::Accepted);
        assert_eq!(res.phase, Phase::LaunchRequested);
        assert_eq!(t.spawns, 1);
    }

    #[test]
    fn another_window_cannot_spawn_anything() {
        let mut host = Host::new(Uuid::new_v4());
        host.authorize_window();
        let mut t = SpyTransport::default();

        let req = request(&host, Operation::Start, OperationBody::Empty {});
        let caller = CallerContext {
            window_label: "some-other-window",
        };
        let res = dispatch(&caller, &mut host, &req, &mut Admits, &mut t);

        assert_eq!(res.reason, Some(Refusal::UnauthorizedWindow));
        assert_eq!(
            t.spawns, 0,
            "an unauthorized window must not reach the transport"
        );
    }

    #[test]
    fn an_unauthorized_window_cannot_write_to_a_live_process() {
        let mut host = Host::new(Uuid::new_v4());
        host.authorize_window();
        let mut t = SpyTransport::default();

        // The operator starts a process and drives it to ready.
        let start = request(&host, Operation::Start, OperationBody::Empty {});
        dispatch(&operator(), &mut host, &start, &mut Admits, &mut t);
        host.registry_mut()
            .set_state(&start.identity, crate::state::TransportState::Ready);

        // A different window tries to type into it.
        let input = request(
            &host,
            Operation::Input,
            OperationBody::Input {
                text: "malicious".into(),
            },
        );
        let caller = CallerContext { window_label: "" };
        let res = dispatch(&caller, &mut host, &input, &mut Admits, &mut t);

        assert_eq!(res.reason, Some(Refusal::UnauthorizedWindow));
        assert_eq!(t.inputs, 0);
    }

    #[test]
    fn an_unauthorized_call_does_not_consume_a_request_id() {
        // The refusal happens before the ledger, so the same id can still be
        // used by the legitimate window afterwards rather than colliding.
        let mut host = Host::new(Uuid::new_v4());
        host.authorize_window();
        let mut t = SpyTransport::default();

        let req = request(&host, Operation::Start, OperationBody::Empty {});
        let intruder = CallerContext {
            window_label: "intruder",
        };
        dispatch(&intruder, &mut host, &req, &mut Admits, &mut t);

        let res = dispatch(&operator(), &mut host, &req, &mut Admits, &mut t);
        assert_eq!(res.status, Status::Accepted);
        assert_eq!(t.spawns, 1);
    }

    #[test]
    fn an_unsupported_version_precedes_window_refusal() {
        let mut host = Host::new(Uuid::new_v4());
        let mut t = SpyTransport::default();
        let mut req = request(&host, Operation::Start, OperationBody::Empty {});
        req.contract_version = "unsupported".into();
        let caller = CallerContext {
            window_label: "other",
        };
        let res = dispatch(&caller, &mut host, &req, &mut Admits, &mut t);
        assert_eq!(res.reason, Some(Refusal::UnsupportedVersion));
        assert_eq!(t.spawns, 0);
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
