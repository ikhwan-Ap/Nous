//! Wire contract constants and closed refusal vocabulary for `nous_local_host/v1`.

use serde::{Deserialize, Serialize};

/// The only contract version this host speaks when talking to the local
/// TypeScript admission/start-context routes.
pub const CONTRACT_VERSION: &str = "nous_local_host/v1";

/// Closed refusal vocabulary shared across the local HTTP bridge and Tauri IPC.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Refusal {
    InvalidRequest,
    UnsupportedVersion,
    UnauthorizedWindow,
    StaleHost,
    RequestConflict,
    RequestCapacity,
    UnknownExecution,
    IdentityMismatch,
    NotAdmitted,
    AuthorityUnavailable,
    ContextIncomplete,
    ContextOverflow,
    HostUnavailable,
    UnsupportedOperation,
    NotOwned,
    NotRunning,
    ProcessLimit,
    InvalidInput,
    InvalidSize,
    ResumeUnavailable,
    TransportFailed,
}
