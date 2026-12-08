//! Request de-duplication within one host epoch.
//!
//! Repeating an exact request returns its recorded outcome instead of replaying
//! the input or spawning a second process. The same id carrying a *different*
//! request returns `request_conflict` — a renderer bug must not silently
//! overwrite history.
//!
//! On capacity exhaustion the ledger refuses new commands rather than evicting
//! dedupe history, because evicting is what would let a replay through. One
//! control slot per owned process is reserved so `interrupt` and `close` stay
//! reachable even when the ordinary ledger is full: the user must always be
//! able to stop something.

use crate::contract::{limits, Operation, Refusal, Response};
use std::collections::HashMap;
use uuid::Uuid;

/// A structural digest of a request, used to tell "same request again" from
/// "different request, same id".
pub type RequestDigest = u64;

pub struct RequestLedger {
    entries: HashMap<Uuid, Entry>,
    /// Reserved control slots, one per owned process.
    reserved_control: usize,
}

struct Entry {
    digest: RequestDigest,
    response: Response,
}

/// What the ledger says to do before an operation runs.
#[derive(Debug, PartialEq)]
pub enum Admit {
    /// Not seen before; proceed and then record the outcome.
    Fresh,
    /// Seen before with the same digest; return the recorded response.
    Replay(Box<Response>),
    Reject(Refusal),
}

impl RequestLedger {
    pub fn new() -> Self {
        Self {
            entries: HashMap::new(),
            reserved_control: 0,
        }
    }

    /// Keep `interrupt`/`close` reachable for `owned` processes.
    pub fn set_owned_process_count(&mut self, owned: usize) {
        self.reserved_control = owned.min(limits::MAX_REQUEST_LEDGER);
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn admit(&self, id: Uuid, digest: RequestDigest, op: Operation) -> Admit {
        if let Some(entry) = self.entries.get(&id) {
            return if entry.digest == digest {
                Admit::Replay(Box::new(entry.response.clone()))
            } else {
                Admit::Reject(Refusal::RequestConflict)
            };
        }

        // A control operation may use the reserved headroom; ordinary work
        // may not.
        let is_control = matches!(op, Operation::Interrupt | Operation::Close);
        let ceiling = if is_control {
            limits::MAX_REQUEST_LEDGER
        } else {
            limits::MAX_REQUEST_LEDGER.saturating_sub(self.reserved_control)
        };

        if self.entries.len() >= ceiling {
            return Admit::Reject(Refusal::RequestCapacity);
        }
        Admit::Fresh
    }

    /// Record the outcome of a request admitted as [`Admit::Fresh`].
    pub fn record(&mut self, id: Uuid, digest: RequestDigest, response: Response) {
        self.entries.insert(id, Entry { digest, response });
    }
}

impl Default for RequestLedger {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::{
        HostControlIdentity, OperationBody, Phase, Request, Status, CONTRACT_VERSION,
    };

    fn request(id: Uuid, op: Operation, body: OperationBody) -> Request {
        Request {
            contract_version: CONTRACT_VERSION.into(),
            request_id: id,
            host_epoch: Uuid::nil(),
            operation: op,
            identity: HostControlIdentity {
                project_id: "nous".into(),
                session_id: "s1".into(),
                execution_id: "e1".into(),
            },
            body,
        }
    }

    fn fill(ledger: &mut RequestLedger, n: usize) {
        for _ in 0..n {
            let id = Uuid::new_v4();
            let r = request(
                id,
                Operation::Input,
                OperationBody::Input { text: "x".into() },
            );
            ledger.record(id, 1, Response::accepted(&r, Phase::InputWritten));
        }
    }

    #[test]
    fn an_unseen_request_is_fresh() {
        let ledger = RequestLedger::new();
        assert_eq!(
            ledger.admit(Uuid::new_v4(), 7, Operation::Input),
            Admit::Fresh
        );
    }

    #[test]
    fn an_exact_repeat_replays_rather_than_reruns() {
        let mut ledger = RequestLedger::new();
        let id = Uuid::new_v4();
        let r = request(
            id,
            Operation::Input,
            OperationBody::Input { text: "hi".into() },
        );
        let recorded = Response::accepted(&r, Phase::InputWritten);
        ledger.record(id, 42, recorded.clone());

        match ledger.admit(id, 42, Operation::Input) {
            Admit::Replay(res) => {
                assert_eq!(*res, recorded);
                assert_eq!(res.status, Status::Accepted);
            }
            other => panic!("expected replay, got {other:?}"),
        }
    }

    #[test]
    fn the_same_id_with_a_different_request_conflicts() {
        let mut ledger = RequestLedger::new();
        let id = Uuid::new_v4();
        let r = request(
            id,
            Operation::Input,
            OperationBody::Input { text: "hi".into() },
        );
        ledger.record(id, 42, Response::accepted(&r, Phase::InputWritten));
        assert_eq!(
            ledger.admit(id, 43, Operation::Input),
            Admit::Reject(Refusal::RequestConflict)
        );
    }

    #[test]
    fn a_full_ledger_refuses_instead_of_evicting_history() {
        let mut ledger = RequestLedger::new();
        fill(&mut ledger, limits::MAX_REQUEST_LEDGER);
        assert_eq!(
            ledger.admit(Uuid::new_v4(), 1, Operation::Input),
            Admit::Reject(Refusal::RequestCapacity)
        );
        assert_eq!(ledger.len(), limits::MAX_REQUEST_LEDGER);
    }

    #[test]
    fn control_operations_keep_working_when_ordinary_work_is_capacity_refused() {
        let mut ledger = RequestLedger::new();
        ledger.set_owned_process_count(2);
        // Fill to the ordinary ceiling, leaving only the reserved headroom.
        fill(&mut ledger, limits::MAX_REQUEST_LEDGER - 2);

        assert_eq!(
            ledger.admit(Uuid::new_v4(), 1, Operation::Input),
            Admit::Reject(Refusal::RequestCapacity)
        );
        // The user can still stop the process.
        assert_eq!(
            ledger.admit(Uuid::new_v4(), 1, Operation::Interrupt),
            Admit::Fresh
        );
        assert_eq!(
            ledger.admit(Uuid::new_v4(), 1, Operation::Close),
            Admit::Fresh
        );
    }

    #[test]
    fn even_control_operations_stop_at_the_hard_ceiling() {
        let mut ledger = RequestLedger::new();
        ledger.set_owned_process_count(2);
        fill(&mut ledger, limits::MAX_REQUEST_LEDGER);
        assert_eq!(
            ledger.admit(Uuid::new_v4(), 1, Operation::Close),
            Admit::Reject(Refusal::RequestCapacity)
        );
    }

    #[test]
    fn a_replay_is_returned_even_when_the_ledger_is_full() {
        let mut ledger = RequestLedger::new();
        let id = Uuid::new_v4();
        let r = request(
            id,
            Operation::Input,
            OperationBody::Input { text: "hi".into() },
        );
        ledger.record(id, 9, Response::accepted(&r, Phase::InputWritten));
        fill(&mut ledger, limits::MAX_REQUEST_LEDGER - 1);
        assert!(matches!(
            ledger.admit(id, 9, Operation::Input),
            Admit::Replay(_)
        ));
    }
}
