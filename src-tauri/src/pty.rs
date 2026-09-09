//! The real PTY transport.
//!
//! This is the only module that touches the operating system. Everything above
//! it decided *whether* an operation may happen; this decides *how*, and reports
//! back what it observed.
//!
//! Two rules shape the code:
//!
//! 1. **Report requests, not outcomes.** `write_input` returning `Ok` means
//!    bytes reached the PTY. `request_interrupt` returning `Ok` means the
//!    sequence was written. Neither says the model read anything or that a turn
//!    stopped. Observation arrives separately, as an event.
//! 2. **Transport bytes never become lifecycle state.** Output lives in a
//!    bounded in-memory buffer for the local session and is dropped when the
//!    process is disposed. Nothing here writes to a database, a log, or disk.

use crate::contract::{limits, HostControlIdentity, Refusal};
use crate::discovery::LaunchPlan;
use crate::host::ProcessTransport;
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, PtySystem};
use std::collections::HashMap;
use std::io::Write;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};

/// Default terminal geometry for a freshly launched process, within the
/// contract's bounds. The renderer resizes once it knows its own dimensions.
const DEFAULT_COLS: u16 = 80;
const DEFAULT_ROWS: u16 = 24;

/// What the reader thread reports. Deliberately not the bytes themselves for
/// exit: an exit carries no output.
pub enum PtySignal {
    /// A chunk of terminal output. Transport-only; never persisted.
    Output(Vec<u8>),
    /// The reader saw end-of-file, which means the process closed its side.
    Eof,
}

struct LivePty {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
    /// Receives output from the reader thread. The renderer drains it; if it
    /// cannot keep up, the ownership registry's buffer cap trips first.
    signals: Receiver<PtySignal>,
}

/// Owns live PTYs and performs the operations the host has already authorized.
pub struct PtyTransport {
    pty_system: Box<dyn PtySystem + Send>,
    /// Resolved once, at construction, from the trusted local binding. There is
    /// no path that lets a caller substitute a different executable later.
    executable: std::path::PathBuf,
    live: HashMap<OwnerKey, LivePty>,
    /// Resume ids resolved by the trusted authority, staged for the next spawn
    /// of that identity. Never renderer-supplied.
    pending_resume: HashMap<OwnerKey, String>,
}

type OwnerKey = (String, String, String);

fn key(id: &HostControlIdentity) -> OwnerKey {
    (
        id.project_id.clone(),
        id.session_id.clone(),
        id.execution_id.clone(),
    )
}

impl PtyTransport {
    pub fn new(executable: std::path::PathBuf) -> Self {
        Self {
            pty_system: portable_pty::native_pty_system(),
            executable,
            live: HashMap::new(),
            pending_resume: HashMap::new(),
        }
    }

    /// Stage a native session id for the next spawn of this identity.
    ///
    /// The id comes from the trusted resolver. Nothing here scans a session
    /// directory or picks the most recent file — that would attach to an
    /// arbitrary unrelated session.
    pub fn stage_resume(&mut self, id: &HostControlIdentity, native_session_id: String) {
        self.pending_resume.insert(key(id), native_session_id);
    }

    /// Drain whatever the reader thread has produced for this process.
    ///
    /// Non-blocking: an empty result means nothing new, not that the process
    /// ended. Returns `None` when the identity is not owned.
    pub fn drain_signals(&self, id: &HostControlIdentity) -> Option<Vec<PtySignal>> {
        let live = self.live.get(&key(id))?;
        let mut out = Vec::new();
        while let Ok(signal) = live.signals.try_recv() {
            out.push(signal);
        }
        Some(out)
    }

    /// Whether the process has exited, without blocking.
    ///
    /// `None` means still running or not owned — the caller must not treat an
    /// absent answer as an exit.
    pub fn try_exit_status(&mut self, id: &HostControlIdentity) -> Option<bool> {
        let live = self.live.get_mut(&key(id))?;
        match live.child.try_wait() {
            Ok(Some(_status)) => Some(true),
            _ => None,
        }
    }

    /// Drop a reaped process and its buffers.
    ///
    /// Only call this after the exit was *observed*. Dropping the master closes
    /// the PTY, so calling it early would sever a live session.
    pub fn dispose(&mut self, id: &HostControlIdentity) {
        self.live.remove(&key(id));
        self.pending_resume.remove(&key(id));
    }

    pub fn owned_count(&self) -> usize {
        self.live.len()
    }
}

impl ProcessTransport for PtyTransport {
    fn spawn(&mut self, identity: &HostControlIdentity) -> Result<(u32, u64), Refusal> {
        let plan = match self.pending_resume.remove(&key(identity)) {
            Some(session) => LaunchPlan::resume(self.executable.clone(), &session),
            None => LaunchPlan::fresh(self.executable.clone()),
        };

        let pair = self
            .pty_system
            .openpty(PtySize {
                rows: DEFAULT_ROWS,
                cols: DEFAULT_COLS,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|_| Refusal::HostUnavailable)?;

        // argv is built here, never accepted from a caller.
        let mut cmd = CommandBuilder::new(&plan.executable);
        for arg in &plan.args {
            cmd.arg(arg);
        }

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|_| Refusal::HostUnavailable)?;
        // The slave handle must be dropped or the reader never sees EOF: the
        // held copy would keep the write end open after the child exits.
        drop(pair.slave);

        let pid = child.process_id().unwrap_or(0);
        let writer = pair
            .master
            .take_writer()
            .map_err(|_| Refusal::HostUnavailable)?;
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|_| Refusal::HostUnavailable)?;

        let (tx, rx): (Sender<PtySignal>, Receiver<PtySignal>) = mpsc::channel();
        std::thread::spawn(move || {
            let mut buf = vec![0u8; limits::MAX_OUTPUT_CHUNK_BYTES];
            loop {
                match std::io::Read::read(&mut reader, &mut buf) {
                    Ok(0) => {
                        let _ = tx.send(PtySignal::Eof);
                        break;
                    }
                    Ok(n) => {
                        if tx.send(PtySignal::Output(buf[..n].to_vec())).is_err() {
                            break; // receiver gone: the process was disposed
                        }
                    }
                    Err(_) => {
                        let _ = tx.send(PtySignal::Eof);
                        break;
                    }
                }
            }
        });

        // A start token that distinguishes this launch from a later one that
        // happens to receive the same recycled PID.
        let start_token = next_start_token();

        self.live.insert(
            key(identity),
            LivePty {
                master: pair.master,
                writer,
                child,
                signals: rx,
            },
        );
        Ok((pid, start_token))
    }

    fn write_input(&mut self, identity: &HostControlIdentity, text: &str) -> Result<(), Refusal> {
        let live = self.live.get_mut(&key(identity)).ok_or(Refusal::NotOwned)?;
        // Bytes are written exactly as given. No implicit newline is appended:
        // the contract forbids the host deciding to submit on the user's
        // behalf, and an added newline could answer a permission prompt.
        live.writer
            .write_all(text.as_bytes())
            .map_err(|_| Refusal::TransportFailed)?;
        live.writer.flush().map_err(|_| Refusal::TransportFailed)
    }

    fn request_interrupt(&mut self, identity: &HostControlIdentity) -> Result<(), Refusal> {
        let live = self.live.get_mut(&key(identity)).ok_or(Refusal::NotOwned)?;
        // ETX (Ctrl-C) through the PTY, which is what an interactive terminal
        // sends. This is a *request*: whether the turn stops is observed
        // separately, and an unconfirmed interrupt is never escalated to a kill
        // here.
        live.writer
            .write_all(&[0x03])
            .map_err(|_| Refusal::TransportFailed)?;
        live.writer.flush().map_err(|_| Refusal::TransportFailed)
    }

    fn resize(
        &mut self,
        identity: &HostControlIdentity,
        cols: u32,
        rows: u32,
    ) -> Result<(), Refusal> {
        let live = self.live.get_mut(&key(identity)).ok_or(Refusal::NotOwned)?;
        // Bounds were already validated against the contract ceilings, which
        // fit u16; this conversion cannot truncate meaningfully.
        live.master
            .resize(PtySize {
                rows: rows as u16,
                cols: cols as u16,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|_| Refusal::TransportFailed)
    }

    fn request_close(&mut self, identity: &HostControlIdentity) -> Result<(), Refusal> {
        let live = self.live.get_mut(&key(identity)).ok_or(Refusal::NotOwned)?;
        // Ask the process to end. The mapping stays until the exit is observed,
        // so the slot is not handed to a replacement while this one is alive.
        live.child.kill().map_err(|_| Refusal::TransportFailed)
    }
}

/// Monotonic per host lifetime. Combined with the PID it distinguishes this
/// launch from a later one that inherits a recycled PID.
fn next_start_token() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(1);
    COUNTER.fetch_add(1, Ordering::Relaxed)
}

/// Shared handle for the Tauri command layer, which needs `Send + Sync`.
pub type SharedTransport = Arc<Mutex<PtyTransport>>;

#[cfg(test)]
mod tests {
    use super::*;

    fn ident() -> HostControlIdentity {
        HostControlIdentity {
            project_id: "nous".into(),
            session_id: "s1".into(),
            execution_id: "e1".into(),
        }
    }

    #[test]
    fn operations_on_an_unowned_identity_are_refused() {
        let mut t = PtyTransport::new("nonexistent-binary".into());
        let id = ident();
        assert_eq!(t.write_input(&id, "hi"), Err(Refusal::NotOwned));
        assert_eq!(t.request_interrupt(&id), Err(Refusal::NotOwned));
        assert_eq!(t.resize(&id, 80, 24), Err(Refusal::NotOwned));
        assert_eq!(t.request_close(&id), Err(Refusal::NotOwned));
    }

    #[test]
    fn spawning_a_missing_executable_reports_host_unavailable() {
        let mut t = PtyTransport::new("definitely-not-a-real-binary-xyz".into());
        assert_eq!(t.spawn(&ident()), Err(Refusal::HostUnavailable));
        assert_eq!(t.owned_count(), 0, "a failed spawn must leave no mapping");
    }

    #[test]
    fn draining_an_unowned_identity_yields_nothing_rather_than_an_empty_success() {
        let t = PtyTransport::new("x".into());
        assert!(t.drain_signals(&ident()).is_none());
    }

    #[test]
    fn start_tokens_are_unique_per_launch() {
        let a = next_start_token();
        let b = next_start_token();
        assert_ne!(a, b, "a recycled PID must not resolve to the same identity");
    }
}
