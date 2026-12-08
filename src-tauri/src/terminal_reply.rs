//! Narrow renderer terminal replies, separate from user input and readiness.
//! Rust validates ownership and emits fixed bytes; it never parses CLI output.
//!
//! FROZEN terminal lane (US-25): kept for the official claude CLI in a terminal;
//! do not extend. Claude on the desk runs over ACP via claude-agent-acp
//! (`acp/harnesses/claude.rs`).
use crate::contract::{HostControlIdentity, Refusal};
use crate::host::{Host, ProcessTransport};
use crate::ipc::CallerContext;
use crate::state::TransportState;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub const TERMINAL_REPLY_VERSION: &str = "nous_terminal_reply/v1";
const MAX_CURSOR_REPLIES: u8 = 8;
/// Lifetime ceiling per owned process. A genuine startup handshake needs one
/// reply; ordinary output that merely contains query bytes must not be able to
/// turn frame count into unbounded unsolicited writes into the CLI's stdin.
const MAX_LIFETIME_REPLIES: u32 = 64;
const CURSOR_POSITION_REPLY: &str = "\x1b[1;1R";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TerminalReplyRequest {
    pub contract_version: String,
    pub host_epoch: Uuid,
    pub identity: HostControlIdentity,
    pub incarnation: Uuid,
    pub sequence: u64,
    pub cursor_position_replies: u8,
}

pub fn dispatch_terminal_reply(
    caller: &CallerContext<'_>,
    host: &mut Host,
    request: &TerminalReplyRequest,
    transport: &mut dyn ProcessTransport,
) -> Result<(), Refusal> {
    if request.contract_version != TERMINAL_REPLY_VERSION {
        return Err(Refusal::UnsupportedVersion);
    }
    if !caller.is_operator_window() || !host.window_authorized() {
        return Err(Refusal::UnauthorizedWindow);
    }
    if request.host_epoch != host.epoch() {
        return Err(Refusal::StaleHost);
    }
    for id in [
        &request.identity.project_id,
        &request.identity.session_id,
        &request.identity.execution_id,
    ] {
        if id.is_empty()
            || id.len() > 160
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
        {
            return Err(Refusal::InvalidRequest);
        }
    }
    if !(1..=MAX_CURSOR_REPLIES).contains(&request.cursor_position_replies) {
        return Err(Refusal::InvalidInput);
    }
    let process = host
        .registry_mut()
        .get_mut(&request.identity)
        .ok_or(Refusal::NotOwned)?;
    if request.incarnation != process.incarnation {
        return Err(Refusal::NotOwned);
    }
    if process.transport_failed || process.has_overflowed() {
        return Err(Refusal::TransportFailed);
    }
    if !matches!(
        process.state,
        TransportState::Starting | TransportState::Ready
    ) {
        return Err(Refusal::NotRunning);
    }
    if !process.has_emitted(request.sequence) {
        return Err(Refusal::InvalidRequest);
    }
    if let Some((sequence, count, result)) = process.terminal_reply {
        if request.sequence < sequence
            || (request.sequence == sequence && request.cursor_position_replies != count)
        {
            return Err(Refusal::RequestConflict);
        }
        if request.sequence == sequence {
            return result;
        }
    }
    if process.terminal_replies_written + u32::from(request.cursor_position_replies)
        > MAX_LIFETIME_REPLIES
    {
        return Err(Refusal::RequestCapacity);
    }
    // Reserve before I/O: a failed/partial write must never be repeated.
    process.terminal_replies_written += u32::from(request.cursor_position_replies);
    process.terminal_reply = Some((
        request.sequence,
        request.cursor_position_replies,
        Err(Refusal::TransportFailed),
    ));
    let result = transport.write_input(
        &request.identity,
        &CURSOR_POSITION_REPLY.repeat(request.cursor_position_replies.into()),
    );
    process.terminal_reply = Some((request.sequence, request.cursor_position_replies, result));
    result
}
