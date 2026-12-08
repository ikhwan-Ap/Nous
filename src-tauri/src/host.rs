//! The single entry point a request travels through.
//!
//! FROZEN terminal lane (US-25): kept for the official claude CLI in a terminal;
//! do not extend. Claude on the desk runs over ACP via claude-agent-acp
//! (`acp/harnesses/claude.rs`).
//!
//! Order is fixed here: envelope validation, ledger replay, state matrix,
//! side effect, then record. Putting it in one
//! place is the point; a transport that decides its own order eventually
//! disagrees with the contract.
//!
//! The side effect itself is delegated to a [`ProcessTransport`]. This crate
//! never spawns anything directly, so the whole decision path is testable
//! against a transport that only records what it was asked to do.

use crate::admission::{self, RequestContext};
use crate::contract::{
    HostControlIdentity, Operation, OperationBody, Phase, Refusal, Request, Response, Status,
};
use crate::ledger::{Admit, RequestLedger};
use crate::ownership::OwnershipRegistry;
use crate::state::{decide, Outcome, TransportState};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use uuid::Uuid;

/// What the host asks of the process layer once a request is admitted.
///
/// Every method reports only what was *requested* or *observed* â€” never an
/// interpretation. `write_input` returning `Ok` means bytes reached the PTY,
/// not that the model consumed them.
pub trait ProcessTransport {
    /// Launch a process for an admitted execution. Returns `(pid, start_token)`.
    ///
    /// `project_root` is the directory the child runs in, as named by the
    /// trusted admission answer. It is a parameter rather than staged state
    /// because a launch that silently forgets it is indistinguishable from a
    /// correct one until a session turns out to have no context: the CLI finds
    /// its project hook only when it starts inside the project.
    fn spawn(
        &mut self,
        identity: &HostControlIdentity,
        project_root: Option<&std::path::Path>,
    ) -> Result<(u32, u64), Refusal>;
    fn write_input(&mut self, identity: &HostControlIdentity, text: &str) -> Result<(), Refusal>;
    /// Request interruption of the current turn. Returning `Ok` means the
    /// request was delivered, never that the turn stopped.
    fn request_interrupt(&mut self, identity: &HostControlIdentity) -> Result<(), Refusal>;
    fn resize(
        &mut self,
        identity: &HostControlIdentity,
        cols: u32,
        rows: u32,
    ) -> Result<(), Refusal>;
    /// Ask the process to end. Exit is reported separately, once observed.
    fn request_close(&mut self, identity: &HostControlIdentity) -> Result<(), Refusal>;
}

/// Resolves canonical admission through the trusted TypeScript boundary.
///
/// Rust never mints this authority. A `false` here is not a transport problem;
/// it means the lifecycle authority did not admit the work.
pub trait AdmissionAuthority {
    /// Admit a fresh start, and report the project directory the authority
    /// named for it. `None` means the authority named none — the child then
    /// inherits this host's directory and finds no project hook, so the
    /// caller should treat it as a launch without context, not a normal one.
    fn resolve_start(
        &mut self,
        identity: &HostControlIdentity,
    ) -> Result<Option<std::path::PathBuf>, Refusal>;
    /// Resolve a previously verified native session for resume. `None` means
    /// no history exists â€” never a licence to launch something else.
    fn resolve_resume(&mut self, identity: &HostControlIdentity) -> Result<String, Refusal>;
}

pub struct Host {
    epoch: Uuid,
    ledger: RequestLedger,
    registry: OwnershipRegistry,
    window_authorized: bool,
}

impl Host {
    pub fn new(epoch: Uuid) -> Self {
        Self {
            epoch,
            ledger: RequestLedger::new(),
            registry: OwnershipRegistry::new(epoch),
            window_authorized: false,
        }
    }

    pub fn epoch(&self) -> Uuid {
        self.epoch
    }

    /// Grant the authorized local window capability. Until this is called every
    /// request is refused: Tauri IPC is local transport, not automatic trust.
    pub fn authorize_window(&mut self) {
        self.window_authorized = true;
    }

    pub(crate) fn window_authorized(&self) -> bool {
        self.window_authorized
    }

    pub fn registry(&self) -> &OwnershipRegistry {
        &self.registry
    }

    pub fn registry_mut(&mut self) -> &mut OwnershipRegistry {
        &mut self.registry
    }

    pub fn handle(
        &mut self,
        req: &Request,
        authority: &mut dyn AdmissionAuthority,
        transport: &mut dyn ProcessTransport,
    ) -> Response {
        let ctx = RequestContext {
            window_authorized: self.window_authorized,
            host_epoch: self.epoch,
        };
        if let Err(reason) = admission::validate(&ctx, req) {
            return Response::rejected(req, reason);
        }
        let digest = digest_of(req);

        // Only valid envelopes enter the non-evicting ledger.
        self.ledger
            .set_owned_process_count(self.registry.occupied_slots());
        match self.ledger.admit(req.request_id, digest, req.operation) {
            Admit::Replay(recorded) => return *recorded,
            Admit::Reject(reason) => return Response::rejected(req, reason),
            Admit::Fresh => {}
        }

        let response = self.execute(req, authority, transport);
        self.ledger.record(req.request_id, digest, response.clone());
        response
    }

    fn execute(
        &mut self,
        req: &Request,
        authority: &mut dyn AdmissionAuthority,
        transport: &mut dyn ProcessTransport,
    ) -> Response {
        // Read-side failure cannot free a live slot or disable local close.
        if self
            .registry
            .get(&req.identity)
            .is_some_and(|p| p.transport_failed && crate::state::occupies_slot(p.state))
            && matches!(req.operation, Operation::Input | Operation::Resize)
        {
            return Response::rejected(req, Refusal::TransportFailed);
        }
        // State matrix after validation and dedupe.
        let state = self.registry.state_of(&req.identity);
        match decide(state, req.operation) {
            Outcome::Idempotent(status) => Response::idempotent(req, status),
            Outcome::Reject(reason) => Response::rejected(req, reason),
            Outcome::Accept(phase) => self.perform(req, phase, transport),
            Outcome::RequiresAdmission => self.admit_then_launch(req, authority, transport),
        }
    }

    /// Side effects on an already-owned process.
    fn perform(
        &mut self,
        req: &Request,
        phase: Phase,
        transport: &mut dyn ProcessTransport,
    ) -> Response {
        let id = &req.identity;
        let result = match (req.operation, &req.body) {
            (Operation::Input, OperationBody::Input { text }) => transport.write_input(id, text),
            (Operation::Interrupt, _) => transport.request_interrupt(id),
            (Operation::Resize, OperationBody::Resize { cols, rows }) => {
                transport.resize(id, *cols, *rows)
            }
            (Operation::Close, _) => transport.request_close(id),
            // The matrix only yields Accept for the arms above; anything else
            // is a contract bug, not a runtime condition.
            _ => Err(Refusal::UnsupportedOperation),
        };

        match result {
            Ok(()) => {
                if req.operation == Operation::Close {
                    // Closing, not closed. The slot stays held until the reap
                    // is observed.
                    self.registry.set_state(id, TransportState::Closing);
                }
                Response::accepted(req, phase)
            }
            Err(reason) => Response::rejected(req, reason),
        }
    }

    /// `start` and `resume` on an identity with no live mapping.
    fn admit_then_launch(
        &mut self,
        req: &Request,
        authority: &mut dyn AdmissionAuthority,
        transport: &mut dyn ProcessTransport,
    ) -> Response {
        let id = &req.identity;

        // Authority before capacity: a request the lifecycle did not admit
        // should not consume a slot even momentarily.
        let admitted = match req.operation {
            Operation::Start => authority.resolve_start(id),
            // Resume reaches for the same project hooks and settings a fresh
            // start does, so it runs in the same place. The session reference
            // itself is staged separately by the transport.
            Operation::Resume => authority.resolve_resume(id).map(|_| None),
            _ => Err(Refusal::UnsupportedOperation),
        };
        let project_root = match admitted {
            Ok(root) => root,
            Err(reason) => return Response::rejected(req, reason),
        };

        // Capacity is checked before spawning so a refusal leaves no orphan.
        if self.registry.occupied_slots() >= crate::contract::limits::MAX_OWNED_PROCESSES {
            return Response::rejected(req, Refusal::ProcessLimit);
        }

        let (pid, token) = match transport.spawn(id, project_root.as_deref()) {
            Ok(v) => v,
            Err(reason) => return Response::rejected(req, reason),
        };

        match self.registry.admit_new(id.clone(), pid, token) {
            Ok(_incarnation) => {
                let phase = if req.operation == Operation::Resume {
                    Phase::ResumeRequested
                } else {
                    Phase::LaunchRequested
                };
                Response::accepted(req, phase)
            }
            Err(reason) => Response::rejected(req, reason),
        }
    }
}

/// Structural digest of a request, for ledger dedupe. Deliberately excludes
/// `request_id` â€” the id is the key, and hashing it would make every entry
/// unique and defeat conflict detection.
fn digest_of(req: &Request) -> u64 {
    let mut h = DefaultHasher::new();
    req.contract_version.hash(&mut h);
    req.host_epoch.hash(&mut h);
    format!("{:?}", req.operation).hash(&mut h);
    req.identity.project_id.hash(&mut h);
    req.identity.session_id.hash(&mut h);
    req.identity.execution_id.hash(&mut h);
    match &req.body {
        OperationBody::Input { text } => {
            "input".hash(&mut h);
            text.hash(&mut h);
        }
        OperationBody::Resize { cols, rows } => {
            "resize".hash(&mut h);
            cols.hash(&mut h);
            rows.hash(&mut h);
        }
        OperationBody::Empty {} => "empty".hash(&mut h),
    }
    h.finish()
}

/// Convenience for callers that only need to know whether a response succeeded.
pub fn is_accepted(res: &Response) -> bool {
    matches!(res.status, Status::Accepted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::CONTRACT_VERSION;

    #[derive(Default)]
    struct RecordingTransport {
        spawned: Vec<HostControlIdentity>,
        /// What the host passed the transport as the child's directory, per
        /// spawn. Recorded so a test can prove the authority's answer reaches
        /// the launch rather than being resolved and then dropped.
        spawned_roots: Vec<Option<std::path::PathBuf>>,
        inputs: Vec<String>,
        interrupts: usize,
        closes: usize,
        resizes: Vec<(u32, u32)>,
        next_pid: u32,
        fail_spawn: Option<Refusal>,
    }

    impl ProcessTransport for RecordingTransport {
        fn spawn(
            &mut self,
            identity: &HostControlIdentity,
            project_root: Option<&std::path::Path>,
        ) -> Result<(u32, u64), Refusal> {
            if let Some(r) = self.fail_spawn {
                return Err(r);
            }
            self.spawned.push(identity.clone());
            self.spawned_roots
                .push(project_root.map(|p| p.to_path_buf()));
            self.next_pid += 1;
            Ok((1000 + self.next_pid, self.next_pid as u64))
        }
        fn write_input(&mut self, _: &HostControlIdentity, text: &str) -> Result<(), Refusal> {
            self.inputs.push(text.to_string());
            Ok(())
        }
        fn request_interrupt(&mut self, _: &HostControlIdentity) -> Result<(), Refusal> {
            self.interrupts += 1;
            Ok(())
        }
        fn resize(&mut self, _: &HostControlIdentity, c: u32, r: u32) -> Result<(), Refusal> {
            self.resizes.push((c, r));
            Ok(())
        }
        fn request_close(&mut self, _: &HostControlIdentity) -> Result<(), Refusal> {
            self.closes += 1;
            Ok(())
        }
    }

    struct AlwaysAdmits;
    impl AdmissionAuthority for AlwaysAdmits {
        fn resolve_start(
            &mut self,
            _: &HostControlIdentity,
        ) -> Result<Option<std::path::PathBuf>, Refusal> {
            Ok(None)
        }
        fn resolve_resume(&mut self, _: &HostControlIdentity) -> Result<String, Refusal> {
            Ok("native-session-1".into())
        }
    }

    /// Admits, and names a project directory the way the real resolver does.
    struct AdmitsIntoRoot(std::path::PathBuf);
    impl AdmissionAuthority for AdmitsIntoRoot {
        fn resolve_start(
            &mut self,
            _: &HostControlIdentity,
        ) -> Result<Option<std::path::PathBuf>, Refusal> {
            Ok(Some(self.0.clone()))
        }
        fn resolve_resume(&mut self, _: &HostControlIdentity) -> Result<String, Refusal> {
            Ok("native-session-1".into())
        }
    }

    struct NeverAdmits(Refusal);
    impl AdmissionAuthority for NeverAdmits {
        fn resolve_start(
            &mut self,
            _: &HostControlIdentity,
        ) -> Result<Option<std::path::PathBuf>, Refusal> {
            Err(self.0)
        }
        fn resolve_resume(&mut self, _: &HostControlIdentity) -> Result<String, Refusal> {
            Err(self.0)
        }
    }

    fn ident(execution: &str) -> HostControlIdentity {
        HostControlIdentity {
            project_id: "nous".into(),
            session_id: "s1".into(),
            execution_id: execution.into(),
        }
    }

    fn req(host: &Host, op: Operation, body: OperationBody, id: &str) -> Request {
        Request {
            contract_version: CONTRACT_VERSION.into(),
            request_id: Uuid::new_v4(),
            host_epoch: host.epoch(),
            operation: op,
            identity: ident(id),
            body,
        }
    }

    fn authorized_host() -> Host {
        let mut h = Host::new(Uuid::new_v4());
        h.authorize_window();
        h
    }

    /// Start a process and drive it to `ready`, the precondition for the
    /// interactive operations.
    fn started_and_ready(host: &mut Host, t: &mut RecordingTransport, execution: &str) {
        let r = req(host, Operation::Start, OperationBody::Empty {}, execution);
        let res = host.handle(&r, &mut AlwaysAdmits, t);
        assert_eq!(res.status, Status::Accepted);
        host.registry_mut()
            .set_state(&ident(execution), TransportState::Ready);
    }

    /// Start a process and leave it in `starting`.
    fn started(host: &mut Host, t: &mut RecordingTransport, execution: &str) {
        let r = req(host, Operation::Start, OperationBody::Empty {}, execution);
        host.handle(&r, &mut AlwaysAdmits, t);
    }

    #[test]
    fn an_unauthorized_window_is_refused_before_anything_runs() {
        let mut host = Host::new(Uuid::new_v4()); // window not authorized
        let mut t = RecordingTransport::default();
        let r = req(&host, Operation::Start, OperationBody::Empty {}, "e1");
        let res = host.handle(&r, &mut AlwaysAdmits, &mut t);

        assert_eq!(res.status, Status::Rejected);
        assert_eq!(res.reason, Some(Refusal::UnauthorizedWindow));
        assert!(
            t.spawned.is_empty(),
            "nothing may spawn for an unauthorized window"
        );
    }

    #[test]
    fn the_directory_the_authority_named_reaches_the_launch() {
        // Resolving a project root and then dropping it looks identical to a
        // correct start until the session turns out to have no context: the
        // CLI discovers its project hook only when it starts in the project.
        let root = std::path::PathBuf::from("D:\\projects\\example");
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        let r = req(&host, Operation::Start, OperationBody::Empty {}, "e1");
        let res = host.handle(&r, &mut AdmitsIntoRoot(root.clone()), &mut t);

        assert_eq!(res.status, Status::Accepted);
        assert_eq!(t.spawned_roots, vec![Some(root)]);
    }

    #[test]
    fn an_authority_that_names_no_directory_launches_without_one() {
        // The honest reading of silence: the host does not invent a directory
        // for a start the authority did not place.
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        let r = req(&host, Operation::Start, OperationBody::Empty {}, "e1");
        host.handle(&r, &mut AlwaysAdmits, &mut t);

        assert_eq!(t.spawned_roots, vec![None]);
    }

    #[test]
    fn start_spawns_once_and_reports_only_launch_requested() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        let r = req(&host, Operation::Start, OperationBody::Empty {}, "e1");
        let res = host.handle(&r, &mut AlwaysAdmits, &mut t);

        assert_eq!(res.status, Status::Accepted);
        // Not "running", not "ready" â€” only that a launch was requested.
        assert_eq!(res.phase, Phase::LaunchRequested);
        assert_eq!(t.spawned.len(), 1);
        assert_eq!(
            host.registry().state_of(&ident("e1")),
            Some(TransportState::Starting)
        );
    }

    #[test]
    fn replaying_a_start_does_not_spawn_a_second_process() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        let r = req(&host, Operation::Start, OperationBody::Empty {}, "e1");

        let first = host.handle(&r, &mut AlwaysAdmits, &mut t);
        let second = host.handle(&r, &mut AlwaysAdmits, &mut t);

        assert_eq!(
            first, second,
            "an exact repeat returns the recorded outcome"
        );
        assert_eq!(t.spawned.len(), 1, "the process must not be spawned twice");
    }

    #[test]
    fn replaying_an_input_does_not_write_twice() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        started_and_ready(&mut host, &mut t, "e1");

        let r = req(
            &host,
            Operation::Input,
            OperationBody::Input {
                text: "rm -rf /".into(),
            },
            "e1",
        );
        host.handle(&r, &mut AlwaysAdmits, &mut t);
        host.handle(&r, &mut AlwaysAdmits, &mut t);

        assert_eq!(
            t.inputs.len(),
            1,
            "a replayed input must not reach the PTY twice"
        );
    }

    #[test]
    fn the_same_id_carrying_a_different_request_conflicts() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        started_and_ready(&mut host, &mut t, "e1");

        let mut a = req(
            &host,
            Operation::Input,
            OperationBody::Input { text: "one".into() },
            "e1",
        );
        host.handle(&a, &mut AlwaysAdmits, &mut t);

        // Same request id, different payload.
        a.body = OperationBody::Input { text: "two".into() };
        let res = host.handle(&a, &mut AlwaysAdmits, &mut t);

        assert_eq!(res.reason, Some(Refusal::RequestConflict));
        assert_eq!(t.inputs, vec!["one".to_string()]);
    }

    #[test]
    fn authority_refusal_prevents_any_spawn() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        let r = req(&host, Operation::Start, OperationBody::Empty {}, "e1");
        let res = host.handle(&r, &mut NeverAdmits(Refusal::NotAdmitted), &mut t);

        assert_eq!(res.reason, Some(Refusal::NotAdmitted));
        assert!(t.spawned.is_empty());
        assert_eq!(
            host.registry().occupied_slots(),
            0,
            "a refusal must leave no slot held"
        );
    }

    #[test]
    fn a_failed_spawn_leaves_no_orphan_mapping() {
        let mut host = authorized_host();
        let mut t = RecordingTransport {
            fail_spawn: Some(Refusal::HostUnavailable),
            ..Default::default()
        };
        let r = req(&host, Operation::Start, OperationBody::Empty {}, "e1");
        let res = host.handle(&r, &mut AlwaysAdmits, &mut t);

        assert_eq!(res.reason, Some(Refusal::HostUnavailable));
        assert!(host.registry().state_of(&ident("e1")).is_none());
        assert_eq!(host.registry().occupied_slots(), 0);
    }

    #[test]
    fn input_before_ready_never_reaches_the_pty() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        started(&mut host, &mut t, "e1");
        // Still `starting`.
        let r = req(
            &host,
            Operation::Input,
            OperationBody::Input { text: "hi".into() },
            "e1",
        );
        let res = host.handle(&r, &mut AlwaysAdmits, &mut t);

        assert_eq!(res.reason, Some(Refusal::NotRunning));
        assert!(t.inputs.is_empty());
    }

    #[test]
    fn close_moves_to_closing_and_keeps_the_slot() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        started_and_ready(&mut host, &mut t, "e1");

        let res = host.handle(
            &req(&host, Operation::Close, OperationBody::Empty {}, "e1"),
            &mut AlwaysAdmits,
            &mut t,
        );
        assert_eq!(res.phase, Phase::CloseRequested);
        assert_eq!(
            host.registry().state_of(&ident("e1")),
            Some(TransportState::Closing)
        );
        assert_eq!(
            host.registry().occupied_slots(),
            1,
            "the slot frees only on observed reap"
        );
        assert_eq!(t.closes, 1);
    }

    #[test]
    fn a_second_close_does_not_reach_the_transport_again() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        started_and_ready(&mut host, &mut t, "e1");
        host.handle(
            &req(&host, Operation::Close, OperationBody::Empty {}, "e1"),
            &mut AlwaysAdmits,
            &mut t,
        );

        // A distinct request id, so this is not a ledger replay.
        let res = host.handle(
            &req(&host, Operation::Close, OperationBody::Empty {}, "e1"),
            &mut AlwaysAdmits,
            &mut t,
        );
        assert_eq!(res.status, Status::AlreadyActive);
        assert_eq!(
            t.closes, 1,
            "a slow close must not be escalated into a second kill"
        );
    }

    #[test]
    fn interrupt_is_requested_never_reported_as_stopped() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        started_and_ready(&mut host, &mut t, "e1");

        let res = host.handle(
            &req(&host, Operation::Interrupt, OperationBody::Empty {}, "e1"),
            &mut AlwaysAdmits,
            &mut t,
        );
        assert_eq!(res.phase, Phase::InterruptRequested);
        assert_eq!(
            host.registry().state_of(&ident("e1")),
            Some(TransportState::Ready),
            "the process stays alive; interrupt is not a kill"
        );
    }

    #[test]
    fn a_stale_epoch_cannot_drive_a_live_process() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        started_and_ready(&mut host, &mut t, "e1");

        let mut stale = req(
            &host,
            Operation::Input,
            OperationBody::Input { text: "hi".into() },
            "e1",
        );
        stale.host_epoch = Uuid::new_v4();
        let res = host.handle(&stale, &mut AlwaysAdmits, &mut t);

        assert_eq!(res.reason, Some(Refusal::StaleHost));
        assert!(t.inputs.is_empty());
    }

    #[test]
    fn the_process_limit_is_enforced_across_executions() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        for i in 0..crate::contract::limits::MAX_OWNED_PROCESSES {
            let r = req(
                &host,
                Operation::Start,
                OperationBody::Empty {},
                &format!("e{i}"),
            );
            assert_eq!(
                host.handle(&r, &mut AlwaysAdmits, &mut t).status,
                Status::Accepted
            );
        }
        let overflow = req(&host, Operation::Start, OperationBody::Empty {}, "eN");
        let res = host.handle(&overflow, &mut AlwaysAdmits, &mut t);

        assert_eq!(res.reason, Some(Refusal::ProcessLimit));
        assert_eq!(
            t.spawned.len(),
            crate::contract::limits::MAX_OWNED_PROCESSES
        );
    }

    #[test]
    fn resume_without_history_never_launches_something_else() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        let r = req(&host, Operation::Resume, OperationBody::Empty {}, "e1");
        let res = host.handle(&r, &mut NeverAdmits(Refusal::ResumeUnavailable), &mut t);

        assert_eq!(res.reason, Some(Refusal::ResumeUnavailable));
        assert!(
            t.spawned.is_empty(),
            "a missing session must not fall back to a fresh launch"
        );
    }

    #[test]
    fn invalid_envelopes_do_not_exhaust_the_request_ledger() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        for _ in 0..crate::contract::limits::MAX_REQUEST_LEDGER + 1 {
            let mut invalid = req(&host, Operation::Start, OperationBody::Empty {}, "e1");
            invalid.host_epoch = Uuid::new_v4();
            assert_eq!(
                host.handle(&invalid, &mut AlwaysAdmits, &mut t).reason,
                Some(Refusal::StaleHost)
            );
        }
        let valid = req(&host, Operation::Start, OperationBody::Empty {}, "e1");
        assert_eq!(
            host.handle(&valid, &mut AlwaysAdmits, &mut t).status,
            Status::Accepted
        );
        assert_eq!(t.spawned.len(), 1);
    }

    #[test]
    fn read_failure_refuses_work_but_keeps_close_and_ownership() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        started_and_ready(&mut host, &mut t, "e1");
        host.registry_mut()
            .get_mut(&ident("e1"))
            .unwrap()
            .transport_failed = true;
        let input = req(
            &host,
            Operation::Input,
            OperationBody::Input { text: "x".into() },
            "e1",
        );
        assert_eq!(
            host.handle(&input, &mut AlwaysAdmits, &mut t).reason,
            Some(Refusal::TransportFailed)
        );
        assert!(t.inputs.is_empty());
        let restart = req(&host, Operation::Start, OperationBody::Empty {}, "e1");
        assert_eq!(
            host.handle(&restart, &mut AlwaysAdmits, &mut t).status,
            Status::AlreadyActive
        );
        assert_eq!(t.spawned.len(), 1);
        let close = req(&host, Operation::Close, OperationBody::Empty {}, "e1");
        assert_eq!(
            host.handle(&close, &mut AlwaysAdmits, &mut t).phase,
            Phase::CloseRequested
        );
        assert_eq!(t.closes, 1);
        assert_eq!(host.registry().occupied_slots(), 1);
    }

    #[test]
    fn an_oversized_input_is_refused_before_the_matrix_is_consulted() {
        let mut host = authorized_host();
        let mut t = RecordingTransport::default();
        // No mapping exists, so a matrix-first order would answer
        // `unknown_execution`; the envelope must be judged first.
        let text = "a".repeat(crate::contract::limits::MAX_INPUT_FRAME_BYTES + 1);
        let r = req(&host, Operation::Input, OperationBody::Input { text }, "e1");
        let res = host.handle(&r, &mut AlwaysAdmits, &mut t);

        assert_eq!(res.reason, Some(Refusal::InvalidInput));
    }
}
