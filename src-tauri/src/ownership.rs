//! Ownership of local CLI processes, and the sequencing of their output.
//!
//! The registry answers one question: does *this* host, in *this* epoch, own a
//! live process for that identity? Knowing a PID, an execution id, or a
//! transcript filename is not ownership. Nothing here spawns a process — the
//! PTY layer does that and reports back — so the ownership rules can be tested
//! without touching the operating system.

use crate::contract::{limits, HostControlIdentity, Refusal};
use crate::state::{occupies_slot, TransportState};
use std::collections::HashMap;
use uuid::Uuid;

/// One owned process.
pub struct OwnedProcess {
    pub identity: HostControlIdentity,
    /// Distinguishes this process lifetime from the next for the same
    /// identity, even when a native resume reuses the CLI's session UUID.
    pub incarnation: Uuid,
    pub state: TransportState,
    /// An observation failure is not a terminal process state. Keep the slot
    /// and local close control until this process has actually been reaped.
    pub transport_failed: bool,
    /// OS process id, plus enough to detect reuse. A PID alone is not an
    /// identifier: the OS recycles them, and a recycled PID must never be
    /// mistaken for the process we launched.
    pub pid: u32,
    pub start_token: u64,
    /// Strictly increasing per incarnation, so a gap is detectable.
    next_sequence: u64,
    /// Last terminal-reply frame/result; constant-space dedupe, no raw bytes.
    pub(crate) terminal_reply: Option<(u64, u8, Result<(), Refusal>)>,
    /// Replies written over this process lifetime. The per-frame cap alone is
    /// no bound: CLI output containing queries arrives across many frames, and
    /// each one would otherwise refresh the budget.
    pub(crate) terminal_replies_written: u32,
    pending_output_bytes: usize,
    /// Set once output has been dropped; the renderer is told rather than
    /// shown an intact-looking terminal.
    overflowed: bool,
}

impl OwnedProcess {
    /// Allocate the next output sequence number.
    pub fn next_sequence(&mut self) -> u64 {
        let seq = self.next_sequence;
        self.next_sequence += 1;
        seq
    }

    pub(crate) fn has_emitted(&self, sequence: u64) -> bool {
        sequence < self.next_sequence
    }

    pub fn has_overflowed(&self) -> bool {
        self.overflowed
    }

    pub fn pending_output_bytes(&self) -> usize {
        self.pending_output_bytes
    }

    /// Buffer an output chunk. Returns `false` when the chunk cannot be
    /// buffered within the cap; the caller must then emit `output_overflow`
    /// with an explicit sequence gap rather than dropping bytes silently.
    pub fn buffer_output(&mut self, len: usize) -> bool {
        if self.overflowed {
            return false;
        }
        if len > limits::MAX_OUTPUT_CHUNK_BYTES {
            self.overflowed = true;
            return false;
        }
        if self.pending_output_bytes + len > limits::MAX_PENDING_OUTPUT_BYTES {
            self.overflowed = true;
            return false;
        }
        self.pending_output_bytes += len;
        true
    }

    /// Renderer consumed buffered output.
    pub fn drain_output(&mut self, len: usize) {
        self.pending_output_bytes = self.pending_output_bytes.saturating_sub(len);
    }
}

/// Key for the owned-process map. Scoped by all three identity fields so a
/// session in one project can never address a process in another.
type OwnerKey = (String, String, String);

fn key(id: &HostControlIdentity) -> OwnerKey {
    (
        id.project_id.clone(),
        id.session_id.clone(),
        id.execution_id.clone(),
    )
}

pub struct OwnershipRegistry {
    /// Fresh per host lifetime. Restart changes the epoch, invalidating every
    /// handle from the previous run rather than letting one attach by guess.
    epoch: Uuid,
    processes: HashMap<OwnerKey, OwnedProcess>,
}

impl OwnershipRegistry {
    pub fn new(epoch: Uuid) -> Self {
        Self {
            epoch,
            processes: HashMap::new(),
        }
    }

    pub fn epoch(&self) -> Uuid {
        self.epoch
    }

    pub fn get(&self, id: &HostControlIdentity) -> Option<&OwnedProcess> {
        self.processes.get(&key(id))
    }

    pub fn get_mut(&mut self, id: &HostControlIdentity) -> Option<&mut OwnedProcess> {
        self.processes.get_mut(&key(id))
    }

    pub fn state_of(&self, id: &HostControlIdentity) -> Option<TransportState> {
        self.get(id).map(|p| p.state)
    }

    /// Identities of processes still holding a slot.
    ///
    /// The observation loop iterates this rather than the whole map: a mapping
    /// that has already been reaped has nothing left to observe.
    pub fn live_identities(&self) -> Vec<HostControlIdentity> {
        self.processes
            .values()
            .filter(|p| occupies_slot(p.state))
            .map(|p| p.identity.clone())
            .collect()
    }

    /// Processes currently holding a slot.
    pub fn occupied_slots(&self) -> usize {
        self.processes
            .values()
            .filter(|p| occupies_slot(p.state))
            .count()
    }

    /// Reserve a slot for a new process. Fails when the host is at capacity.
    pub fn admit_new(
        &mut self,
        identity: HostControlIdentity,
        pid: u32,
        start_token: u64,
    ) -> Result<Uuid, Refusal> {
        if let Some(existing) = self.processes.get(&key(&identity)) {
            if occupies_slot(existing.state) {
                // The state matrix decides what to answer; the registry only
                // refuses to double-own.
                return Err(Refusal::NotOwned);
            }
        }
        if self.occupied_slots() >= limits::MAX_OWNED_PROCESSES {
            return Err(Refusal::ProcessLimit);
        }

        let incarnation = Uuid::new_v4();
        self.processes.insert(
            key(&identity),
            OwnedProcess {
                identity,
                incarnation,
                state: TransportState::Starting,
                transport_failed: false,
                pid,
                start_token,
                next_sequence: 0,
                terminal_reply: None,
                terminal_replies_written: 0,
                pending_output_bytes: 0,
                overflowed: false,
            },
        );
        Ok(incarnation)
    }

    pub fn set_state(&mut self, id: &HostControlIdentity, state: TransportState) {
        if let Some(p) = self.processes.get_mut(&key(id)) {
            p.state = state;
        }
    }

    /// Confirm an observation belongs to the exact owned process.
    ///
    /// A PID match alone is insufficient: PIDs are recycled, so a late
    /// observation from a dead process could otherwise be attributed to its
    /// replacement. The incarnation and start token close that window.
    pub fn owns(&self, id: &HostControlIdentity, incarnation: Uuid, pid: u32, token: u64) -> bool {
        self.get(id)
            .map(|p| p.incarnation == incarnation && p.pid == pid && p.start_token == token)
            .unwrap_or(false)
    }

    /// Release a reaped process. Its slot frees only here — never at
    /// `close_requested`, which would let a still-running process be replaced.
    pub fn release_reaped(&mut self, id: &HostControlIdentity) {
        if let Some(p) = self.processes.get_mut(&key(id)) {
            p.state = TransportState::Exited;
            p.pending_output_bytes = 0;
        }
    }

    /// Drop every mapping. Used when the host epoch ends; the caller is
    /// responsible for having closed the processes first.
    pub fn clear(&mut self) {
        self.processes.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ident(project: &str, session: &str, execution: &str) -> HostControlIdentity {
        HostControlIdentity {
            project_id: project.into(),
            session_id: session.into(),
            execution_id: execution.into(),
        }
    }

    fn registry() -> OwnershipRegistry {
        OwnershipRegistry::new(Uuid::new_v4())
    }

    #[test]
    fn an_unknown_identity_owns_nothing() {
        let r = registry();
        assert!(r.get(&ident("nous", "s1", "e1")).is_none());
        assert_eq!(r.state_of(&ident("nous", "s1", "e1")), None);
    }

    #[test]
    fn identity_is_scoped_across_all_three_fields() {
        let mut r = registry();
        r.admit_new(ident("nous", "s1", "e1"), 100, 7).unwrap();
        // Same execution id, different project: a different process entirely.
        assert!(r.get(&ident("other", "s1", "e1")).is_none());
        assert!(r.get(&ident("nous", "s2", "e1")).is_none());
        assert!(r.get(&ident("nous", "s1", "e2")).is_none());
        assert!(r.get(&ident("nous", "s1", "e1")).is_some());
    }

    #[test]
    fn a_recycled_pid_is_not_ownership() {
        let mut r = registry();
        let id = ident("nous", "s1", "e1");
        let incarnation = r.admit_new(id.clone(), 4242, 7).unwrap();

        assert!(r.owns(&id, incarnation, 4242, 7));
        // Right PID, stale incarnation — a late observation from the previous
        // process must not be attributed to this one.
        assert!(!r.owns(&id, Uuid::new_v4(), 4242, 7));
        // Right incarnation, different start token.
        assert!(!r.owns(&id, incarnation, 4242, 8));
    }

    #[test]
    fn the_host_refuses_to_exceed_its_process_limit() {
        let mut r = registry();
        for i in 0..limits::MAX_OWNED_PROCESSES {
            let id = ident("nous", "s1", &format!("e{i}"));
            assert!(r.admit_new(id, 100 + i as u32, 1).is_ok());
        }
        let overflow = ident("nous", "s1", "eN");
        assert_eq!(r.admit_new(overflow, 999, 1), Err(Refusal::ProcessLimit));
    }

    #[test]
    fn a_closing_process_still_holds_its_slot() {
        let mut r = registry();
        for i in 0..limits::MAX_OWNED_PROCESSES {
            r.admit_new(ident("nous", "s1", &format!("e{i}")), 100 + i as u32, 1)
                .unwrap();
        }
        // Requesting close does not free capacity...
        r.set_state(&ident("nous", "s1", "e0"), TransportState::Closing);
        assert_eq!(r.occupied_slots(), limits::MAX_OWNED_PROCESSES);
        assert_eq!(
            r.admit_new(ident("nous", "s1", "eN"), 999, 1),
            Err(Refusal::ProcessLimit)
        );

        // ...only the observed reap does.
        r.release_reaped(&ident("nous", "s1", "e0"));
        assert_eq!(r.occupied_slots(), limits::MAX_OWNED_PROCESSES - 1);
        assert!(r.admit_new(ident("nous", "s1", "eN"), 999, 1).is_ok());
    }

    #[test]
    fn restarting_an_exited_execution_gets_a_new_incarnation() {
        let mut r = registry();
        let id = ident("nous", "s1", "e1");
        let first = r.admit_new(id.clone(), 100, 1).unwrap();
        r.release_reaped(&id);
        let second = r.admit_new(id.clone(), 101, 2).unwrap();

        assert_ne!(
            first, second,
            "a new process must not inherit the old mapping"
        );
        assert!(!r.owns(&id, first, 100, 1));
        assert!(r.owns(&id, second, 101, 2));
    }

    #[test]
    fn output_sequence_is_strictly_increasing() {
        let mut r = registry();
        let id = ident("nous", "s1", "e1");
        r.admit_new(id.clone(), 100, 1).unwrap();
        let p = r.get_mut(&id).unwrap();
        let seqs: Vec<u64> = (0..5).map(|_| p.next_sequence()).collect();
        assert_eq!(seqs, vec![0, 1, 2, 3, 4]);
    }

    #[test]
    fn output_beyond_the_buffer_cap_overflows_rather_than_dropping_silently() {
        let mut r = registry();
        let id = ident("nous", "s1", "e1");
        r.admit_new(id.clone(), 100, 1).unwrap();
        let p = r.get_mut(&id).unwrap();

        let chunk = limits::MAX_OUTPUT_CHUNK_BYTES;
        let chunks_to_fill = limits::MAX_PENDING_OUTPUT_BYTES / chunk;
        for _ in 0..chunks_to_fill {
            assert!(p.buffer_output(chunk));
        }
        assert!(!p.has_overflowed());

        // One chunk past the cap.
        assert!(!p.buffer_output(chunk));
        assert!(
            p.has_overflowed(),
            "the renderer must be told, not shown an intact terminal"
        );

        // Once overflowed, it stays overflowed until the gap is reported.
        assert!(!p.buffer_output(1));
    }

    #[test]
    fn an_oversized_chunk_is_rejected_outright() {
        let mut r = registry();
        let id = ident("nous", "s1", "e1");
        r.admit_new(id.clone(), 100, 1).unwrap();
        let p = r.get_mut(&id).unwrap();
        assert!(!p.buffer_output(limits::MAX_OUTPUT_CHUNK_BYTES + 1));
        assert!(p.has_overflowed());
    }

    #[test]
    fn draining_frees_buffer_room() {
        let mut r = registry();
        let id = ident("nous", "s1", "e1");
        r.admit_new(id.clone(), 100, 1).unwrap();
        let p = r.get_mut(&id).unwrap();
        assert!(p.buffer_output(1000));
        assert_eq!(p.pending_output_bytes(), 1000);
        p.drain_output(600);
        assert_eq!(p.pending_output_bytes(), 400);
        p.drain_output(9999); // saturating, never underflows
        assert_eq!(p.pending_output_bytes(), 0);
    }

    #[test]
    fn a_live_process_cannot_be_double_owned() {
        let mut r = registry();
        let id = ident("nous", "s1", "e1");
        r.admit_new(id.clone(), 100, 1).unwrap();
        assert_eq!(r.admit_new(id, 101, 2), Err(Refusal::NotOwned));
    }
}
