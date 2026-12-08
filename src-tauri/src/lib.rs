//! Nous local host adapter.
//!
//! # Boundary
//!
//! This crate owns *transport*: installed ACP coding CLI child processes and
//! the framing around them. It does not own lifecycle authority. Canonical
//! task, run, plan, generation, and admission identity come from the trusted
//! TypeScript resolver backed by PostgreSQL; this crate never writes
//! authoritative state and never compiles context itself.
//!
//! # Two channels that must never share a sink
//!
//! 1. **Interactive transport** — user input and agent session output. They may
//!    exist transiently in bounded memory for the user's local session. They can
//!    contain private data and are not lifecycle evidence: never persisted to
//!    PostgreSQL, memory, logs, analytics, crash reports, or Git.
//! 2. **Lifecycle channel** — validated metadata, canonical identity, digests,
//!    pointers, and bounded outcomes only.

pub mod acp;
pub mod api_read;
pub mod brand;
pub mod bridge;
pub mod contract;
pub mod endpoint;
pub mod ipc;
pub mod keychain;
pub mod settings_store;

pub use brand::{
    ACP_EVENT_CHANNEL, ENV_PREFIX, EVENTS_ALIAS_VIEW, EVENTS_TABLE, IPC_SCHEME,
    KEYCHAIN_SERVICE, SESSION_HEADER,
};
pub use contract::{Refusal, CONTRACT_VERSION};

#[cfg(test)]
mod contract_tests {
    use super::*;
    use serde_json::json;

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
}
