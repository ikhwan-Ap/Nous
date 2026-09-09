//! Request-time validation, in the contract's fixed refusal precedence.
//!
//! Precedence is: contract version → authorized window capability → envelope
//! shape → host epoch → operation → identity → operation body. It is fixed so
//! that a caller cannot learn anything from the *order* of refusals — a stale
//! epoch never reveals whether an identity exists, because the epoch is checked
//! first.

use crate::contract::{limits, Operation, OperationBody, Refusal, Request, CONTRACT_VERSION};
use uuid::Uuid;

/// Facts the host knows before consulting the state matrix.
pub struct RequestContext {
    /// Whether the calling webview holds the authorized local window
    /// capability. Tauri IPC is local transport, not automatically trusted.
    pub window_authorized: bool,
    /// This host's epoch. A fresh random UUID per host lifetime, so handles
    /// from a previous run are fenced off rather than silently reused.
    pub host_epoch: Uuid,
}

/// Validate a request. `Ok(())` means it may proceed to the state matrix.
pub fn validate(ctx: &RequestContext, req: &Request) -> Result<(), Refusal> {
    // 1. Contract version.
    if req.contract_version != CONTRACT_VERSION {
        return Err(Refusal::UnsupportedVersion);
    }

    // 2. Window capability, before anything that could leak state.
    if !ctx.window_authorized {
        return Err(Refusal::UnauthorizedWindow);
    }

    // 3. Envelope shape.
    if req.request_id.is_nil() {
        return Err(Refusal::InvalidRequest);
    }

    // 4. Host epoch. Checked before identity so a stale handle cannot probe
    //    which executions exist.
    if req.host_epoch != ctx.host_epoch {
        return Err(Refusal::StaleHost);
    }

    // 5. Operation — implicit: the enum is closed, so an unknown operation
    //    fails to deserialize before reaching here.

    // 6. Identity.
    validate_identity(req)?;

    // 7. Operation body.
    validate_body(req.operation, &req.body)
}

fn validate_identity(req: &Request) -> Result<(), Refusal> {
    let id = &req.identity;
    if id.project_id.trim().is_empty()
        || id.session_id.trim().is_empty()
        || id.execution_id.trim().is_empty()
    {
        return Err(Refusal::InvalidRequest);
    }
    Ok(())
}

fn validate_body(op: Operation, body: &OperationBody) -> Result<(), Refusal> {
    match (op, body) {
        (Operation::Input, OperationBody::Input { text }) => validate_input_text(text),
        (Operation::Resize, OperationBody::Resize { cols, rows }) => validate_size(*cols, *rows),
        // start / interrupt / resume / close all take `{}`.
        (Operation::Start, OperationBody::Empty {})
        | (Operation::Interrupt, OperationBody::Empty {})
        | (Operation::Resume, OperationBody::Empty {})
        | (Operation::Close, OperationBody::Empty {}) => Ok(()),
        // A body that does not match its operation is an envelope violation.
        _ => Err(Refusal::InvalidRequest),
    }
}

fn validate_input_text(text: &str) -> Result<(), Refusal> {
    if text.is_empty() {
        return Err(Refusal::InvalidInput);
    }
    // Bounded in *bytes*, not characters: the PTY write is bytes, and a frame
    // of multi-byte characters would otherwise slip past a char-count check.
    if text.len() > limits::MAX_INPUT_FRAME_BYTES {
        return Err(Refusal::InvalidInput);
    }
    if text.contains('\0') {
        return Err(Refusal::InvalidInput);
    }
    Ok(())
}

fn validate_size(cols: u32, rows: u32) -> Result<(), Refusal> {
    if !(limits::MIN_COLS..=limits::MAX_COLS).contains(&cols) {
        return Err(Refusal::InvalidSize);
    }
    if !(limits::MIN_ROWS..=limits::MAX_ROWS).contains(&rows) {
        return Err(Refusal::InvalidSize);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::HostControlIdentity;

    fn identity() -> HostControlIdentity {
        HostControlIdentity {
            project_id: "nous".into(),
            session_id: "s1".into(),
            execution_id: "e1".into(),
        }
    }

    fn ctx(epoch: Uuid) -> RequestContext {
        RequestContext {
            window_authorized: true,
            host_epoch: epoch,
        }
    }

    fn req(epoch: Uuid, operation: Operation, body: OperationBody) -> Request {
        Request {
            contract_version: CONTRACT_VERSION.into(),
            request_id: Uuid::new_v4(),
            host_epoch: epoch,
            operation,
            identity: identity(),
            body,
        }
    }

    #[test]
    fn a_well_formed_request_passes() {
        let e = Uuid::new_v4();
        assert_eq!(
            validate(&ctx(e), &req(e, Operation::Start, OperationBody::Empty {})),
            Ok(())
        );
    }

    #[test]
    fn version_is_checked_before_window_capability() {
        let e = Uuid::new_v4();
        let mut r = req(e, Operation::Start, OperationBody::Empty {});
        r.contract_version = "nous_local_host/v2".into();
        let unauthorized = RequestContext {
            window_authorized: false,
            host_epoch: e,
        };
        // Both are wrong; precedence says the version wins.
        assert_eq!(
            validate(&unauthorized, &r),
            Err(Refusal::UnsupportedVersion)
        );
    }

    #[test]
    fn an_unauthorized_window_cannot_probe_epoch_or_identity() {
        let e = Uuid::new_v4();
        let r = req(Uuid::new_v4(), Operation::Start, OperationBody::Empty {});
        let unauthorized = RequestContext {
            window_authorized: false,
            host_epoch: e,
        };
        // The epoch is also stale, but the window refusal must come first.
        assert_eq!(
            validate(&unauthorized, &r),
            Err(Refusal::UnauthorizedWindow)
        );
    }

    #[test]
    fn a_stale_epoch_is_refused_before_identity_is_examined() {
        let e = Uuid::new_v4();
        let mut r = req(Uuid::new_v4(), Operation::Start, OperationBody::Empty {});
        r.identity.project_id = String::new(); // also invalid
        assert_eq!(validate(&ctx(e), &r), Err(Refusal::StaleHost));
    }

    #[test]
    fn blank_identity_fields_are_refused() {
        let e = Uuid::new_v4();
        for field in 0..3 {
            let mut r = req(e, Operation::Start, OperationBody::Empty {});
            match field {
                0 => r.identity.project_id = "  ".into(),
                1 => r.identity.session_id = String::new(),
                _ => r.identity.execution_id = "\t".into(),
            }
            assert_eq!(validate(&ctx(e), &r), Err(Refusal::InvalidRequest));
        }
    }

    #[test]
    fn a_body_from_the_wrong_operation_is_an_envelope_violation() {
        let e = Uuid::new_v4();
        let r = req(
            e,
            Operation::Start,
            OperationBody::Input { text: "hi".into() },
        );
        assert_eq!(validate(&ctx(e), &r), Err(Refusal::InvalidRequest));
    }

    #[test]
    fn input_frames_are_bounded_in_bytes_not_characters() {
        let e = Uuid::new_v4();
        // 'é' is two bytes: 8_193 chars is 16_386 bytes, over the cap while a
        // character count would still pass.
        let text = "é".repeat(8_193);
        assert!(text.chars().count() < limits::MAX_INPUT_FRAME_BYTES);
        assert!(text.len() > limits::MAX_INPUT_FRAME_BYTES);
        let r = req(e, Operation::Input, OperationBody::Input { text });
        assert_eq!(validate(&ctx(e), &r), Err(Refusal::InvalidInput));
    }

    #[test]
    fn empty_and_nul_bearing_input_are_refused() {
        let e = Uuid::new_v4();
        for text in ["", "ok\0then"] {
            let r = req(
                e,
                Operation::Input,
                OperationBody::Input { text: text.into() },
            );
            assert_eq!(validate(&ctx(e), &r), Err(Refusal::InvalidInput));
        }
    }

    #[test]
    fn a_full_size_input_frame_is_still_accepted() {
        let e = Uuid::new_v4();
        let text = "a".repeat(limits::MAX_INPUT_FRAME_BYTES);
        let r = req(e, Operation::Input, OperationBody::Input { text });
        assert_eq!(validate(&ctx(e), &r), Ok(()));
    }

    #[test]
    fn terminal_sizes_are_bounded_at_both_ends() {
        let e = Uuid::new_v4();
        let cases = [(19, 24), (401, 24), (80, 4), (80, 201)];
        for (cols, rows) in cases {
            let r = req(e, Operation::Resize, OperationBody::Resize { cols, rows });
            assert_eq!(validate(&ctx(e), &r), Err(Refusal::InvalidSize));
        }
        for (cols, rows) in [(20, 5), (400, 200), (80, 24)] {
            let r = req(e, Operation::Resize, OperationBody::Resize { cols, rows });
            assert_eq!(validate(&ctx(e), &r), Ok(()));
        }
    }
}
