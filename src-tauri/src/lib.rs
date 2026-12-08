//! Nous local host adapter.
//!
//! Implements `nous_local_host/v1` — the contract in
//! `docs/plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md`.
//!
//! # Boundary
//!
//! This crate owns *transport*: an installed coding CLI child process, its PTY,
//! and the framing around them. It does not own lifecycle authority. Canonical
//! task, run, plan, generation, and admission identity come from the trusted
//! TypeScript resolver backed by PostgreSQL; this crate never writes
//! authoritative state and never compiles context itself.
//!
//! # Two channels that must never share a sink
//!
//! 1. **Interactive transport** — user input and PTY bytes. They may exist
//!    transiently in bounded memory for the user's local session. They can
//!    contain private data and are not lifecycle evidence: never persisted to
//!    PostgreSQL, memory, logs, analytics, crash reports, or Git.
//! 2. **Lifecycle channel** — validated metadata, canonical identity, digests,
//!    pointers, and bounded outcomes only.
//!
//! A successful spawn, an accepted input write, terminal output, or exit code 0
//! proves none of: context consumption, task completion, or achievement.

pub mod acp;
pub mod admission;
pub mod api_read;
pub mod brand;
pub mod bridge;
pub mod contract;
pub mod discovery;
pub mod endpoint;
pub mod host;
pub mod ipc;
pub mod keychain;
pub mod ledger;
pub mod ownership;
pub mod pty;
pub mod settings_store;
pub mod state;
pub mod supervisor;
pub mod terminal_reply;

pub use brand::{
    ACP_EVENT_CHANNEL, ENV_PREFIX, EVENTS_ALIAS_VIEW, EVENTS_TABLE, IPC_SCHEME,
    KEYCHAIN_SERVICE, SESSION_HEADER,
};
pub use contract::{
    Event, EventDetail, EventEnvelope, HostControlIdentity, Operation, OperationBody, Phase,
    Refusal, Request, Response, Status, CONTRACT_VERSION,
};
pub use discovery::{DiscoveryError, LaunchPlan};
pub use host::{AdmissionAuthority, Host, ProcessTransport};
pub use ledger::{Admit, RequestLedger};
pub use ownership::{OwnedProcess, OwnershipRegistry};
pub use state::{decide, occupies_slot, Outcome, TransportState};
pub use supervisor::{Emission, OutputFrame, ProcessObserver, Supervisor};

#[cfg(test)]
mod contract_fixtures;

#[cfg(test)]
mod contract_tests {
    use super::*;
    use serde_json::json;
    use uuid::Uuid;

    #[test]
    fn the_wire_format_matches_the_documented_envelope() {
        // Field names cross the IPC boundary and are pinned by shared fixtures
        // on the TypeScript side. Renaming one is a contract change.
        let epoch = Uuid::new_v4();
        let id = Uuid::new_v4();
        let req = Request {
            contract_version: CONTRACT_VERSION.into(),
            request_id: id,
            host_epoch: epoch,
            operation: Operation::Input,
            identity: HostControlIdentity {
                project_id: "nous".into(),
                session_id: "s1".into(),
                execution_id: "e1".into(),
            },
            body: OperationBody::Input {
                text: "hello".into(),
            },
        };

        let v = serde_json::to_value(&req).unwrap();
        assert_eq!(v["contractVersion"], "nous_local_host/v1");
        assert_eq!(v["operation"], "input");
        assert_eq!(v["identity"]["projectId"], "nous");
        assert_eq!(v["identity"]["sessionId"], "s1");
        assert_eq!(v["identity"]["executionId"], "e1");
        assert_eq!(v["body"]["text"], "hello");

        let round_tripped: Request = serde_json::from_value(v).unwrap();
        assert_eq!(round_tripped, req);
    }

    #[test]
    fn an_accepted_response_omits_reason_entirely() {
        let req = Request {
            contract_version: CONTRACT_VERSION.into(),
            request_id: Uuid::new_v4(),
            host_epoch: Uuid::new_v4(),
            operation: Operation::Start,
            identity: HostControlIdentity {
                project_id: "nous".into(),
                session_id: "s1".into(),
                execution_id: "e1".into(),
            },
            body: OperationBody::Empty {},
        };
        let v = serde_json::to_value(Response::accepted(&req, Phase::LaunchRequested)).unwrap();
        assert_eq!(v["status"], "accepted");
        assert_eq!(v["phase"], "launch_requested");
        assert!(v.get("reason").is_none(), "reason must be absent, not null");
    }

    #[test]
    fn refusals_serialize_as_the_documented_tokens() {
        let cases = [
            (Refusal::UnsupportedVersion, "unsupported_version"),
            (Refusal::UnauthorizedWindow, "unauthorized_window"),
            (Refusal::StaleHost, "stale_host"),
            (Refusal::RequestConflict, "request_conflict"),
            (Refusal::UnknownExecution, "unknown_execution"),
            (Refusal::ResumeUnavailable, "resume_unavailable"),
        ];
        for (refusal, token) in cases {
            assert_eq!(serde_json::to_value(refusal).unwrap(), json!(token));
        }
    }

    #[test]
    fn events_carry_no_free_text_channel() {
        // `detail` is a closed enum precisely so raw stderr, commands, paths,
        // or credentials cannot ride along in an observation.
        let ev = EventEnvelope {
            contract_version: CONTRACT_VERSION.into(),
            host_epoch: Uuid::new_v4(),
            identity: HostControlIdentity {
                project_id: "nous".into(),
                session_id: "s1".into(),
                execution_id: "e1".into(),
            },
            incarnation: Uuid::new_v4(),
            event: Event::Exited,
            sequence: None,
            detail: Some(EventDetail::ProcessExit),
        };
        let v = serde_json::to_value(&ev).unwrap();
        assert_eq!(v["event"], "exited");
        assert_eq!(v["detail"], "process_exit");
        assert!(v.get("sequence").is_none());

        // Anything outside the closed vocabulary must fail to parse.
        let mut hostile = serde_json::to_value(&ev).unwrap();
        hostile["detail"] = json!("/home/user/.ssh/id_rsa: permission denied");
        assert!(serde_json::from_value::<EventEnvelope>(hostile).is_err());
    }

    #[test]
    fn an_unknown_operation_fails_to_parse_rather_than_defaulting() {
        let raw = json!({
            "contractVersion": CONTRACT_VERSION,
            "requestId": Uuid::new_v4(),
            "hostEpoch": Uuid::new_v4(),
            "operation": "kill",
            "identity": { "projectId": "n", "sessionId": "s", "executionId": "e" },
            "body": {}
        });
        assert!(serde_json::from_value::<Request>(raw).is_err());
    }
}
