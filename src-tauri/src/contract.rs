//! Wire contract for `nous_local_host/v1`.
//!
//! This module is the closed vocabulary from
//! `docs/plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md`. It holds no process,
//! no PTY, and no I/O — only the shapes that cross the IPC boundary and the
//! refusals that can be returned instead. Keeping it free of runtime lets the
//! state rules be tested without spawning anything.

use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// The only contract version this host speaks.
pub const CONTRACT_VERSION: &str = "nous_local_host/v1";

/// Identity is a *lookup request*, never authority by itself. Canonical task,
/// run, plan, generation, and admission all come from the trusted TypeScript
/// resolver — never from these renderer-supplied fields.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostControlIdentity {
    #[serde(rename = "projectId")]
    pub project_id: String,
    #[serde(rename = "sessionId")]
    pub session_id: String,
    #[serde(rename = "executionId")]
    pub execution_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Operation {
    Start,
    Input,
    Interrupt,
    Resume,
    Resize,
    Close,
}

/// Operation bodies are closed. A body that does not match its operation is an
/// envelope violation, not a runtime error.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum OperationBody {
    Input {
        text: String,
    },
    Resize {
        cols: u32,
        rows: u32,
    },
    /// `start`, `interrupt`, `resume`, and `close` all take `{}`.
    Empty {},
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Request {
    #[serde(rename = "contractVersion")]
    pub contract_version: String,
    #[serde(rename = "requestId")]
    pub request_id: Uuid,
    #[serde(rename = "hostEpoch")]
    pub host_epoch: Uuid,
    pub operation: Operation,
    pub identity: HostControlIdentity,
    pub body: OperationBody,
}

/// `accepted` acknowledges only the named phase. It never means the model read
/// the input, a turn stopped, K5 arrived, or the task succeeded.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Accepted,
    AlreadyActive,
    AlreadyClosed,
    Rejected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    LaunchRequested,
    InputWritten,
    InterruptRequested,
    ResumeRequested,
    Resized,
    CloseRequested,
    None,
}

/// Request-time refusals only. Anything observable only *after* acceptance is
/// an event, not a refusal — see [`Event`].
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Response {
    #[serde(rename = "contractVersion")]
    pub contract_version: String,
    #[serde(rename = "requestId")]
    pub request_id: Uuid,
    #[serde(rename = "hostEpoch")]
    pub host_epoch: Uuid,
    pub identity: HostControlIdentity,
    pub status: Status,
    pub phase: Phase,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<Refusal>,
}

impl Response {
    pub fn accepted(req: &Request, phase: Phase) -> Self {
        Self::of(req, Status::Accepted, phase, None)
    }

    pub fn idempotent(req: &Request, status: Status) -> Self {
        Self::of(req, status, Phase::None, None)
    }

    pub fn rejected(req: &Request, reason: Refusal) -> Self {
        Self::of(req, Status::Rejected, Phase::None, Some(reason))
    }

    fn of(req: &Request, status: Status, phase: Phase, reason: Option<Refusal>) -> Self {
        Self {
            contract_version: CONTRACT_VERSION.to_string(),
            request_id: req.request_id,
            host_epoch: req.host_epoch,
            identity: req.identity.clone(),
            status,
            phase,
            reason,
        }
    }
}

/// Asynchronous observations. Host-generated only, never renderer-supplied,
/// and metadata-only: raw terminal bytes, private stderr, commands, and
/// credentials never appear here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Event {
    StartupReady,
    StartupTimeout,
    InterruptObserved,
    InterruptUnconfirmed,
    Exited,
    OutputOverflow,
    TransportFailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventDetail {
    TurnStopped,
    ProcessExit,
    BufferLimit,
    DeadlineExpired,
    TransportError,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EventEnvelope {
    #[serde(rename = "contractVersion")]
    pub contract_version: String,
    #[serde(rename = "hostEpoch")]
    pub host_epoch: Uuid,
    pub identity: HostControlIdentity,
    /// Distinguishes one owned process lifetime from the next, even when a
    /// native resume reuses the same CLI session UUID.
    pub incarnation: Uuid,
    pub event: Event,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sequence: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<EventDetail>,
}

/// Conservative V1 ceilings. These are limits to test, not measured throughput.
/// The TypeScript fixtures pin the same values; changing one requires reviewed
/// contract versioning on both sides.
pub mod limits {
    pub const MAX_OWNED_PROCESSES: usize = 4;
    pub const MAX_INPUT_FRAME_BYTES: usize = 16_384;
    pub const MAX_OUTPUT_CHUNK_BYTES: usize = 16_384;
    pub const MAX_PENDING_OUTPUT_BYTES: usize = 1_048_576;
    pub const MAX_REQUEST_LEDGER: usize = 4_096;
    pub const MIN_COLS: u32 = 20;
    pub const MAX_COLS: u32 = 400;
    pub const MIN_ROWS: u32 = 5;
    pub const MAX_ROWS: u32 = 200;
    pub const STARTUP_DEADLINE_SECS: u64 = 30;
    pub const INTERRUPT_DEADLINE_SECS: u64 = 5;
    pub const CLOSE_REAP_DEADLINE_SECS: u64 = 10;
}
