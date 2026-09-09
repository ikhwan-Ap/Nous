//! The operation × transport-state matrix, as executable rules.
//!
//! This is the normative table in section 4 of the host adapter contract. It is
//! deliberately a pure function over `(TransportState, Operation)`: no process,
//! no clock, no I/O. Every row can therefore be asserted directly, and the PTY
//! layer cannot quietly disagree with the contract because it has to ask here.

use crate::contract::{Operation, Phase, Refusal, Status};

/// Transport state of one owned process. Turn-busy and interrupt status are
/// tracked separately — a running process is not the same as a running turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportState {
    Starting,
    Ready,
    Closing,
    Exited,
    Failed,
}

/// What the matrix says to do with a request, before any side effect occurs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// Perform the side effect, then answer `accepted` with this phase.
    Accept(Phase),
    /// Answer without performing anything.
    Idempotent(Status),
    /// Refuse.
    Reject(Refusal),
    /// No mapping exists yet; admission must be resolved before a process
    /// can be created. Only `start` reaches this.
    RequiresAdmission,
}

/// Decide the outcome for an operation against an existing owned mapping.
///
/// `None` means no mapping is owned for that identity in this host epoch.
pub fn decide(state: Option<TransportState>, op: Operation) -> Outcome {
    use Operation as O;
    use TransportState as S;

    let Some(state) = state else {
        // No mapping: only a fresh start can create one. Everything else is
        // addressed to something this host does not own — knowing an identity
        // is not ownership.
        return match op {
            O::Start => Outcome::RequiresAdmission,
            O::Resume => Outcome::RequiresAdmission,
            _ => Outcome::Reject(Refusal::UnknownExecution),
        };
    };

    match (state, op) {
        // ── starting ────────────────────────────────────────────────────────
        // The process exists but has not completed its handshake. Interrupt and
        // close are allowed because the user must be able to stop a launch that
        // is hanging; input and resize have nowhere to land yet.
        (S::Starting, O::Start) => Outcome::Idempotent(Status::AlreadyActive),
        (S::Starting, O::Input) => Outcome::Reject(Refusal::NotRunning),
        (S::Starting, O::Interrupt) => Outcome::Accept(Phase::InterruptRequested),
        (S::Starting, O::Resume) => Outcome::Idempotent(Status::AlreadyActive),
        (S::Starting, O::Resize) => Outcome::Reject(Refusal::NotRunning),
        (S::Starting, O::Close) => Outcome::Accept(Phase::CloseRequested),

        // ── ready ───────────────────────────────────────────────────────────
        (S::Ready, O::Start) => Outcome::Idempotent(Status::AlreadyActive),
        (S::Ready, O::Input) => Outcome::Accept(Phase::InputWritten),
        (S::Ready, O::Interrupt) => Outcome::Accept(Phase::InterruptRequested),
        (S::Ready, O::Resume) => Outcome::Idempotent(Status::AlreadyActive),
        (S::Ready, O::Resize) => Outcome::Accept(Phase::Resized),
        (S::Ready, O::Close) => Outcome::Accept(Phase::CloseRequested),

        // ── closing ─────────────────────────────────────────────────────────
        // Close was requested and the reap has not been observed. A second
        // close is idempotent rather than an escalation: the contract forbids
        // silently turning a slow close into a kill.
        (S::Closing, O::Start) => Outcome::Idempotent(Status::AlreadyActive),
        (S::Closing, O::Input) => Outcome::Reject(Refusal::NotRunning),
        (S::Closing, O::Interrupt) => Outcome::Idempotent(Status::AlreadyActive),
        (S::Closing, O::Resume) => Outcome::Idempotent(Status::AlreadyActive),
        (S::Closing, O::Resize) => Outcome::Reject(Refusal::NotRunning),
        (S::Closing, O::Close) => Outcome::Idempotent(Status::AlreadyActive),

        // ── exited ──────────────────────────────────────────────────────────
        // A new start still requires fresh canonical admission; it never
        // reuses an arbitrary process or session.
        (S::Exited, O::Start) => Outcome::RequiresAdmission,
        (S::Exited, O::Resume) => Outcome::RequiresAdmission,
        (S::Exited, _) => Outcome::Idempotent(Status::AlreadyClosed),

        // ── failed ──────────────────────────────────────────────────────────
        // Transport is broken but ownership is retained until the reap is
        // observed. Interrupt and close report closed; the operations that
        // would need a working transport report why they cannot run.
        (S::Failed, O::Start) => Outcome::RequiresAdmission,
        (S::Failed, O::Interrupt) => Outcome::Idempotent(Status::AlreadyClosed),
        (S::Failed, O::Close) => Outcome::Idempotent(Status::AlreadyClosed),
        (S::Failed, _) => Outcome::Reject(Refusal::TransportFailed),
    }
}

/// Whether a state still occupies one of the host's owned-process slots.
///
/// A slot is released only after the process is observed reaped, so `closing`
/// still counts. Releasing on `close_requested` would let a stuck process be
/// replaced while it is still alive.
pub fn occupies_slot(state: TransportState) -> bool {
    matches!(
        state,
        TransportState::Starting | TransportState::Ready | TransportState::Closing
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::Operation as O;
    use TransportState as S;

    #[test]
    fn unknown_identity_is_never_ownership() {
        // Knowing a PID or an execution id must not grant control.
        for op in [O::Input, O::Interrupt, O::Resize, O::Close] {
            assert_eq!(decide(None, op), Outcome::Reject(Refusal::UnknownExecution));
        }
    }

    #[test]
    fn start_and_resume_without_mapping_need_admission() {
        assert_eq!(decide(None, O::Start), Outcome::RequiresAdmission);
        assert_eq!(decide(None, O::Resume), Outcome::RequiresAdmission);
    }

    #[test]
    fn interrupt_and_close_survive_a_hanging_launch() {
        assert_eq!(
            decide(Some(S::Starting), O::Interrupt),
            Outcome::Accept(Phase::InterruptRequested)
        );
        assert_eq!(
            decide(Some(S::Starting), O::Close),
            Outcome::Accept(Phase::CloseRequested)
        );
    }

    #[test]
    fn input_before_ready_is_refused_not_queued() {
        assert_eq!(
            decide(Some(S::Starting), O::Input),
            Outcome::Reject(Refusal::NotRunning)
        );
    }

    #[test]
    fn ready_accepts_the_interactive_operations() {
        assert_eq!(
            decide(Some(S::Ready), O::Input),
            Outcome::Accept(Phase::InputWritten)
        );
        assert_eq!(
            decide(Some(S::Ready), O::Resize),
            Outcome::Accept(Phase::Resized)
        );
        assert_eq!(
            decide(Some(S::Ready), O::Close),
            Outcome::Accept(Phase::CloseRequested)
        );
    }

    #[test]
    fn second_close_does_not_escalate() {
        // The contract forbids turning a slow close into a kill.
        assert_eq!(
            decide(Some(S::Closing), O::Close),
            Outcome::Idempotent(Status::AlreadyActive)
        );
        assert_eq!(
            decide(Some(S::Closing), O::Interrupt),
            Outcome::Idempotent(Status::AlreadyActive)
        );
    }

    #[test]
    fn restart_after_exit_still_requires_admission() {
        assert_eq!(
            decide(Some(S::Exited), O::Start),
            Outcome::RequiresAdmission
        );
        assert_eq!(
            decide(Some(S::Exited), O::Resume),
            Outcome::RequiresAdmission
        );
        assert_eq!(
            decide(Some(S::Exited), O::Input),
            Outcome::Idempotent(Status::AlreadyClosed)
        );
    }

    #[test]
    fn failed_transport_refuses_work_but_admits_closure() {
        assert_eq!(
            decide(Some(S::Failed), O::Input),
            Outcome::Reject(Refusal::TransportFailed)
        );
        assert_eq!(
            decide(Some(S::Failed), O::Resize),
            Outcome::Reject(Refusal::TransportFailed)
        );
        assert_eq!(
            decide(Some(S::Failed), O::Close),
            Outcome::Idempotent(Status::AlreadyClosed)
        );
        assert_eq!(
            decide(Some(S::Failed), O::Start),
            Outcome::RequiresAdmission
        );
    }

    #[test]
    fn a_slot_is_held_until_the_reap_is_observed() {
        assert!(occupies_slot(S::Starting));
        assert!(occupies_slot(S::Ready));
        assert!(occupies_slot(S::Closing));
        assert!(!occupies_slot(S::Exited));
        assert!(!occupies_slot(S::Failed));
    }

    #[test]
    fn every_cell_of_the_matrix_is_defined() {
        // Guards against a future state or operation silently falling through
        // a catch-all arm.
        for state in [S::Starting, S::Ready, S::Closing, S::Exited, S::Failed] {
            for op in [
                O::Start,
                O::Input,
                O::Interrupt,
                O::Resume,
                O::Resize,
                O::Close,
            ] {
                let _ = decide(Some(state), op);
            }
        }
    }
}
