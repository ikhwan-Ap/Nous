//! The real PTY transport.
//!
//! FROZEN terminal lane (US-25): kept for the official claude CLI in a terminal;
//! do not extend. Claude on the desk runs over ACP via claude-agent-acp
//! (`acp/harnesses/claude.rs`).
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
use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::sync::{Arc, Condvar, Mutex};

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
    /// Output was lost beyond the byte budget; subsequent delivery is stopped.
    Overflow,
    /// Read failed. Never alias an I/O error to clean EOF or observed process exit.
    ReadFailed,
}

#[derive(Clone, Copy)]
enum ReaderEnd {
    Eof,
    Overflow,
    Failed,
}

/// Contiguous byte accounting avoids one allocation per tiny OS read. The
/// reader owns only a Weak reference so disposing a PTY clears queued bytes
/// even if the OS read is still blocked.
struct OutputBuffer {
    bytes: VecDeque<u8>,
    end: Option<ReaderEnd>,
    end_delivered: bool,
}

impl OutputBuffer {
    fn new() -> Self {
        Self {
            bytes: VecDeque::new(),
            end: None,
            end_delivered: false,
        }
    }

    fn push(&mut self, bytes: &[u8]) -> bool {
        if self.end.is_some() {
            return false;
        }
        if bytes.len() > limits::MAX_PENDING_OUTPUT_BYTES - self.bytes.len() {
            self.finish(ReaderEnd::Overflow);
            return false;
        }
        let needed = self.bytes.len() + bytes.len();
        if needed > self.bytes.capacity() {
            let capacity = needed
                .max(self.bytes.capacity().saturating_mul(2))
                .min(limits::MAX_PENDING_OUTPUT_BYTES);
            self.bytes.reserve_exact(capacity - self.bytes.len());
        }
        self.bytes.extend(bytes);
        true
    }

    fn finish(&mut self, end: ReaderEnd) {
        if self.end.is_none() {
            self.end = Some(end);
        }
    }

    fn drain(&mut self) -> Vec<PtySignal> {
        let mut signals = Vec::new();
        while !self.bytes.is_empty() {
            let size = self.bytes.len().min(limits::MAX_OUTPUT_CHUNK_BYTES);
            signals.push(PtySignal::Output(self.bytes.drain(..size).collect()));
        }
        if let Some(end) = self.end {
            if !self.end_delivered {
                signals.push(match end {
                    ReaderEnd::Eof => PtySignal::Eof,
                    ReaderEnd::Overflow => PtySignal::Overflow,
                    ReaderEnd::Failed => PtySignal::ReadFailed,
                });
                self.end_delivered = true;
            }
        }
        signals
    }
}

struct SharedOutput {
    output: Mutex<OutputBuffer>,
    room: Condvar,
}

impl SharedOutput {
    fn new() -> Self {
        Self {
            output: Mutex::new(OutputBuffer::new()),
            room: Condvar::new(),
        }
    }

    fn wait_for_room(&self) -> bool {
        let Ok(mut output) = self.output.lock() else {
            return false;
        };
        while output.end.is_none()
            && output.bytes.len()
                > limits::MAX_PENDING_OUTPUT_BYTES - limits::MAX_OUTPUT_CHUNK_BYTES
        {
            match self.room.wait(output) {
                Ok(next) => output = next,
                Err(_) => return false,
            }
        }
        output.end.is_none()
    }

    fn drain(&self) -> Vec<PtySignal> {
        let mut output = match self.output.lock() {
            Ok(output) => output,
            Err(poisoned) => {
                let mut output = poisoned.into_inner();
                output.bytes.clear();
                output.finish(ReaderEnd::Failed);
                output
            }
        };
        let drained = output.drain();
        self.room.notify_all();
        drained
    }

    fn dispose(&self) {
        let mut output = self
            .output
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        output.bytes.clear();
        output.finish(ReaderEnd::Failed);
        self.room.notify_all();
    }
}

fn pump_output(mut reader: impl std::io::Read, reader_signals: std::sync::Weak<SharedOutput>) {
    let mut buf = vec![0u8; limits::MAX_OUTPUT_CHUNK_BYTES];
    loop {
        {
            let Some(signals) = reader_signals.upgrade() else {
                break;
            };
            if !signals.wait_for_room() {
                break;
            }
        }
        let read = reader.read(&mut buf);
        let Some(signals) = reader_signals.upgrade() else {
            break;
        };
        let mut output = match signals.output.lock() {
            Ok(output) => output,
            Err(poisoned) => {
                poisoned.into_inner().finish(ReaderEnd::Failed);
                break;
            }
        };
        match read {
            Ok(0) => {
                output.finish(ReaderEnd::Eof);
                break;
            }
            Ok(n) => {
                if !output.push(&buf[..n]) {
                    break;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => {
                output.finish(ReaderEnd::Failed);
                break;
            }
        }
    }
}

struct LivePty {
    /// Present while the process may still consume the terminal. Dropped by
    /// `finalize_reader` after the exit is observed, which closes the host's
    /// side of the pseudoconsole so the parked reader reaches its end.
    master: Option<Box<dyn MasterPty + Send>>,
    writer: Option<Box<dyn Write + Send>>,
    child: Box<dyn Child + Send + Sync>,
    /// The cap is applied before reader bytes enter this queue, not in a
    /// separate registry after unbounded allocation has already happened.
    signals: Arc<SharedOutput>,
}

impl Drop for LivePty {
    fn drop(&mut self) {
        self.signals.dispose();
    }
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
    /// directory or picks the most recent file â€” that would attach to an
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
        Some(live.signals.drain())
    }

    /// Whether the process has exited, without blocking.
    ///
    /// `None` means still running or not owned â€” the caller must not treat an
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

    /// Close the host's side of the terminal after the exit was observed.
    ///
    /// ConPTY keeps the reader blocked while the host holds the
    /// pseudoconsole. Dropping the master (and writer) here lets the parked
    /// reader observe its end so the two-fact reap can complete. The child
    /// handle and queued output stay untouched until `dispose`.
    pub fn finalize_reader(&mut self, id: &HostControlIdentity) {
        if let Some(live) = self.live.get_mut(&key(id)) {
            live.writer = None;
            live.master = None;
        }
    }

    pub fn owned_count(&self) -> usize {
        self.live.len()
    }

    /// End every owned process on host shutdown and wait, bounded, for each
    /// reap. Returns the identities whose exit was *not* observed.
    ///
    /// Application exit is the one moment where a still-running child cannot be
    /// left to a later poll: the loop is about to stop. Close is still
    /// requested rather than assumed, and an unobserved exit is reported back
    /// instead of being silently treated as a clean shutdown.
    pub fn shutdown(&mut self, deadline: std::time::Duration) -> Vec<HostControlIdentity> {
        let owned: Vec<HostControlIdentity> = self
            .live
            .keys()
            .map(
                |(project_id, session_id, execution_id)| HostControlIdentity {
                    project_id: project_id.clone(),
                    session_id: session_id.clone(),
                    execution_id: execution_id.clone(),
                },
            )
            .collect();

        for id in &owned {
            // A child that already exited is not an error here.
            let _ = self.request_close(id);
        }

        let expires = std::time::Instant::now() + deadline;
        let mut unreaped = Vec::new();
        for id in owned {
            loop {
                if self.try_exit_status(&id) == Some(true) {
                    break;
                }
                if std::time::Instant::now() >= expires {
                    unreaped.push(id.clone());
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            // Dropping the mapping disposes the queue and wakes a parked
            // reader, whether or not the exit was observed.
            self.dispose(&id);
        }
        unreaped
    }
}

impl ProcessTransport for PtyTransport {
    fn spawn(
        &mut self,
        identity: &HostControlIdentity,
        project_root: Option<&std::path::Path>,
    ) -> Result<(u32, u64), Refusal> {
        let plan = match self.pending_resume.remove(&key(identity)) {
            // Resume continues a session the CLI already holds context for.
            Some(session) => LaunchPlan::resume(self.executable.clone(), &session),
            // A fresh launch tells the child which admitted execution it is,
            // so its SessionStart hook can collect that execution's compiled
            // context instead of starting with project orientation alone. The
            // identity is the one this host already resolved through admission.
            None => LaunchPlan::fresh(self.executable.clone())
                .with_start_execution(&identity.execution_id),
        };
        // Both launch shapes run in the project: resume reaches for the same
        // project hooks and settings a fresh start does.
        //
        // A named directory that cannot be honoured refuses the launch. The
        // authority verified it when it admitted the start, but that was an
        // earlier moment; falling back to this host's own directory here would
        // start the CLI where its project hook is not found, and no context
        // would ever be collected for a session that looked healthy.
        let plan = match project_root {
            Some(root) => {
                let placed = plan.in_project_root(root);
                if placed.cwd.is_none() {
                    return Err(Refusal::ContextIncomplete);
                }
                placed
            }
            None => plan,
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
        // The project directory the trusted authority named. Absent, the child
        // inherits this host's â€” which finds no project hook.
        if let Some(cwd) = &plan.cwd {
            cmd.cwd(cwd);
        }
        // Start correlation and admitted scope are identifiers, never context
        // or endpoint credentials. The child otherwise keeps the environment
        // the user configured for their CLI.
        for (name, value) in &plan.env {
            cmd.env(name, value);
        }
        if !plan.env.is_empty() {
            // The CLI's own session_id is not the Nous session scope. Carry
            // the admitted scope so pickup can authenticate AND resolve it.
            cmd.env(crate::discovery::START_PROJECT_ENV, &identity.project_id);
            cmd.env(crate::discovery::START_SESSION_ENV, &identity.session_id);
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
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|_| Refusal::HostUnavailable)?;

        let signals = Arc::new(SharedOutput::new());
        let reader_signals = Arc::downgrade(&signals);
        std::thread::spawn(move || pump_output(reader, reader_signals));

        // A start token that distinguishes this launch from a later one that
        // happens to receive the same recycled PID.
        let start_token = next_start_token();

        self.live.insert(
            key(identity),
            LivePty {
                master: Some(pair.master),
                writer: Some(writer),
                child,
                signals,
            },
        );
        Ok((pid, start_token))
    }

    fn write_input(&mut self, identity: &HostControlIdentity, text: &str) -> Result<(), Refusal> {
        let live = self.live.get_mut(&key(identity)).ok_or(Refusal::NotOwned)?;
        let writer = live.writer.as_mut().ok_or(Refusal::TransportFailed)?;
        // Bytes are written exactly as given. No implicit newline is appended:
        // the contract forbids the host deciding to submit on the user's
        // behalf, and an added newline could answer a permission prompt.
        writer
            .write_all(text.as_bytes())
            .map_err(|_| Refusal::TransportFailed)?;
        writer.flush().map_err(|_| Refusal::TransportFailed)
    }

    fn request_interrupt(&mut self, identity: &HostControlIdentity) -> Result<(), Refusal> {
        let live = self.live.get_mut(&key(identity)).ok_or(Refusal::NotOwned)?;
        let writer = live.writer.as_mut().ok_or(Refusal::TransportFailed)?;
        // ETX (Ctrl-C) through the PTY, which is what an interactive terminal
        // sends. This is a *request*: whether the turn stops is observed
        // separately, and an unconfirmed interrupt is never escalated to a kill
        // here.
        writer
            .write_all(&[0x03])
            .map_err(|_| Refusal::TransportFailed)?;
        writer.flush().map_err(|_| Refusal::TransportFailed)
    }

    fn resize(
        &mut self,
        identity: &HostControlIdentity,
        cols: u32,
        rows: u32,
    ) -> Result<(), Refusal> {
        let live = self.live.get_mut(&key(identity)).ok_or(Refusal::NotOwned)?;
        let master = live.master.as_mut().ok_or(Refusal::TransportFailed)?;
        // Bounds were already validated against the contract ceilings, which
        // fit u16; this conversion cannot truncate meaningfully.
        master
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

impl crate::supervisor::ProcessObserver for PtyTransport {
    fn drain_signals(&mut self, identity: &HostControlIdentity) -> Option<Vec<PtySignal>> {
        PtyTransport::drain_signals(self, identity)
    }

    fn try_exit_status(&mut self, identity: &HostControlIdentity) -> Option<bool> {
        PtyTransport::try_exit_status(self, identity)
    }

    fn finalize_reader(&mut self, identity: &HostControlIdentity) {
        PtyTransport::finalize_reader(self, identity)
    }

    fn dispose(&mut self, identity: &HostControlIdentity) {
        PtyTransport::dispose(self, identity)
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
        assert_eq!(t.spawn(&ident(), None), Err(Refusal::HostUnavailable));
        assert_eq!(t.owned_count(), 0, "a failed spawn must leave no mapping");
    }

    #[test]
    fn draining_an_unowned_identity_yields_nothing_rather_than_an_empty_success() {
        let t = PtyTransport::new("x".into());
        assert!(t.drain_signals(&ident()).is_none());
    }

    #[test]
    fn reader_buffer_accepts_exactly_the_byte_budget_then_reports_loss_once() {
        let mut buffer = OutputBuffer::new();
        for _ in 0..limits::MAX_PENDING_OUTPUT_BYTES / limits::MAX_OUTPUT_CHUNK_BYTES {
            assert!(buffer.push(&vec![b'x'; limits::MAX_OUTPUT_CHUNK_BYTES]));
        }
        assert_eq!(buffer.bytes.len(), limits::MAX_PENDING_OUTPUT_BYTES);
        assert!(!buffer.push(b"lost"));
        assert_eq!(buffer.bytes.len(), limits::MAX_PENDING_OUTPUT_BYTES);
        assert!(!buffer.push(b"also lost"));
        let signals = buffer.drain();
        let sizes: Vec<_> = signals
            .iter()
            .filter_map(|s| match s {
                PtySignal::Output(bytes) => Some(bytes.len()),
                _ => None,
            })
            .collect();
        assert_eq!(
            sizes.iter().sum::<usize>(),
            limits::MAX_PENDING_OUTPUT_BYTES
        );
        assert!(sizes
            .iter()
            .all(|size| *size <= limits::MAX_OUTPUT_CHUNK_BYTES));
        assert!(matches!(signals.last(), Some(PtySignal::Overflow)));
        assert!(buffer.drain().is_empty());
        assert!(!buffer.push(b"must not restart after loss"));
    }

    #[test]
    fn one_byte_reads_cannot_allocate_an_unbounded_queue_of_frames() {
        let mut buffer = OutputBuffer::new();
        for _ in 0..limits::MAX_PENDING_OUTPUT_BYTES {
            assert!(buffer.push(b"a"));
        }
        assert_eq!(buffer.bytes.len(), limits::MAX_PENDING_OUTPUT_BYTES);
        assert!(!buffer.push(b"b"));
        assert_eq!(
            buffer.drain().len(),
            limits::MAX_PENDING_OUTPUT_BYTES / limits::MAX_OUTPUT_CHUNK_BYTES + 1
        );
    }

    #[test]
    fn draining_returns_capacity_without_changing_output_order() {
        let mut buffer = OutputBuffer::new();
        for text in [b"abc".as_slice(), b"def"] {
            assert!(buffer.push(text));
        }
        let first = buffer.drain();
        assert!(matches!(&first[..], [PtySignal::Output(bytes)] if bytes == b"abcdef"));
        assert_eq!(buffer.bytes.len(), 0);
        assert!(buffer.push(&vec![b'x'; limits::MAX_PENDING_OUTPUT_BYTES]));
    }

    #[test]
    fn read_error_is_not_reported_as_clean_eof() {
        let mut buffer = OutputBuffer::new();
        assert!(buffer.push(b"before failure"));
        buffer.finish(ReaderEnd::Failed);
        buffer.finish(ReaderEnd::Eof);
        let signals = buffer.drain();
        assert!(matches!(signals.last(), Some(PtySignal::ReadFailed)));
        assert!(!buffer.push(b"after failure"));
        assert!(buffer.drain().is_empty());
    }

    #[test]
    fn a_full_reader_waits_until_drain_releases_space() {
        let shared = Arc::new(SharedOutput::new());
        assert!(shared
            .output
            .lock()
            .unwrap()
            .push(&vec![0; limits::MAX_PENDING_OUTPUT_BYTES]));
        let waiting = Arc::clone(&shared);
        let (tx, rx) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            tx.send(waiting.wait_for_room()).unwrap();
        });
        assert!(rx
            .recv_timeout(std::time::Duration::from_millis(50))
            .is_err());
        shared.drain();
        assert!(rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap());
        worker.join().unwrap();
    }

    #[test]
    fn disposal_wakes_a_backpressured_reader_and_clears_bytes() {
        let shared = Arc::new(SharedOutput::new());
        assert!(shared
            .output
            .lock()
            .unwrap()
            .push(&vec![0; limits::MAX_PENDING_OUTPUT_BYTES]));
        let waiting = Arc::clone(&shared);
        let worker = std::thread::spawn(move || waiting.wait_for_room());
        shared.dispose();
        assert!(!worker.join().unwrap());
        assert!(shared.output.lock().unwrap().bytes.is_empty());
    }

    #[test]
    fn the_reader_applies_backpressure_and_delivers_all_bytes_after_drain() {
        use std::io::Cursor;
        use std::time::{Duration, Instant};
        let expected = vec![b'z'; limits::MAX_PENDING_OUTPUT_BYTES * 2 + 17];
        let shared = Arc::new(SharedOutput::new());
        let weak = Arc::downgrade(&shared);
        let source = Cursor::new(expected.clone());
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            pump_output(source, weak);
            done_tx.send(()).unwrap();
        });
        let deadline = Instant::now() + Duration::from_secs(5);
        while shared.output.lock().unwrap().bytes.len() < limits::MAX_PENDING_OUTPUT_BYTES
            && Instant::now() < deadline
        {
            std::thread::yield_now();
        }
        let paused_bytes = shared.output.lock().unwrap().bytes.len();
        let paused = done_rx.try_recv().is_err();
        let mut received = Vec::new();
        let mut eof = false;
        let mut failed = false;
        while !eof && Instant::now() < deadline {
            for signal in shared.drain() {
                match signal {
                    PtySignal::Output(bytes) => received.extend(bytes),
                    PtySignal::Eof => eof = true,
                    _ => failed = true,
                }
            }
            std::thread::yield_now();
        }
        shared.dispose();
        done_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        worker.join().unwrap();
        assert_eq!(paused_bytes, limits::MAX_PENDING_OUTPUT_BYTES);
        assert!(paused, "reader must wait before exhausting its source");
        assert!(eof && !failed);
        assert_eq!(received, expected);
    }

    #[test]
    #[cfg(windows)]
    fn a_spawned_child_really_receives_the_start_correlation() {
        // A real child, not the plan struct: `LaunchPlan` holding the variable
        // proves nothing if the spawn never passes it on, and that gap would
        // leave every hook falling back to project orientation while the code
        // read as though context were delivered.
        use std::time::{Duration, Instant};
        let mut transport = PtyTransport::new("cmd.exe".into());
        let id = ident();
        transport.spawn(&id, None).expect("native cmd spawn");
        let mut killer = transport.live.get(&key(&id)).unwrap().child.clone_killer();
        // ConPTY opens with a cursor-position query and the shell blocks until
        // it is answered; without this reply the probe below is never read.
        // Synthetic terminal CPR, not application input.
        transport
            .write_input(&id, "\u{1b}[1;1R")
            .expect("answer CPR");
        // Ask the child itself what it inherited. `echo %VAR%` prints the
        // literal name when the variable is unset, so the two outcomes are
        // distinguishable rather than both looking like silence.
        let echo =
            "@echo %NOUS_START_PROJECT_ID%/%NOUS_START_SESSION_ID%/%NOUS_START_EXECUTION_ID%";
        let expected = format!("{}/{}/{}", id.project_id, id.session_id, id.execution_id);
        transport
            .write_input(&id, &format!("{}\r\n", echo))
            .expect("write probe");
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut seen = String::new();
        while Instant::now() < deadline {
            let bytes = transport
                .live
                .get(&key(&id))
                .unwrap()
                .signals
                .output
                .lock()
                .unwrap()
                .bytes
                .clone();
            seen = String::from_utf8_lossy(&bytes.iter().copied().collect::<Vec<u8>>()).to_string();
            if seen
                .split_once(echo)
                .is_some_and(|(_, answer)| answer.contains(&expected))
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = killer.kill();
        transport.dispose(&id);
        // The terminal echoes the typed command, so the variable NAME always
        // appears. Only what follows that echo is the child's answer: an unset
        // variable prints the literal `%NAME%` there, a set one prints a value.
        let answer = seen
            .split_once(echo)
            .map(|(_, rest)| rest.to_string())
            .unwrap_or_default();
        assert!(
            answer.contains(&expected),
            "the child never reported the complete scope; it answered: {answer:?}"
        );
        assert!(
            !answer.contains(&format!("%{}%", crate::discovery::START_EXECUTION_ENV)),
            "the variable was unset in the child; it answered: {answer:?}"
        );
    }

    #[test]
    fn a_project_root_that_cannot_be_honoured_refuses_the_spawn() {
        // The authority validated this directory when it admitted the start;
        // it can still be gone by the time we spawn. Launching anyway would
        // silently run the CLI in this host's own directory, where its project
        // hook is never found — the exact silence the directory exists to end.
        let missing = std::env::temp_dir().join(format!("nous-gone-{}", uuid::Uuid::new_v4()));
        let mut transport = PtyTransport::new("cmd.exe".into());
        assert_eq!(
            transport.spawn(&ident(), Some(missing.as_path())),
            Err(Refusal::ContextIncomplete)
        );
        assert!(
            transport.live.is_empty(),
            "a refused launch must leave no live process"
        );
    }

    #[test]
    #[cfg(windows)]
    fn a_spawned_child_really_runs_in_its_staged_project_root() {
        // The project hook is registered with ${CLAUDE_PROJECT_DIR} paths, so a
        // CLI only discovers it when it starts inside that project. A child that
        // inherits the desktop host's directory finds no hook at all, and the
        // compiled context delivered over the pickup endpoint never arrives â€”
        // while every layer above reads as though it had.
        use std::time::{Duration, Instant};
        let leaf = format!("nous-cwd-{}", uuid::Uuid::new_v4());
        let root = std::env::temp_dir().join(&leaf);
        std::fs::create_dir_all(&root).expect("fixture root");
        // Match on the unique leaf, not the whole path: Windows may report the
        // parents in 8.3 short form, which differs textually from the path we
        // passed while naming the same directory. The leaf is a fresh UUID, so
        // no other directory on the machine can satisfy this.
        let expected = leaf;

        let mut transport = PtyTransport::new("cmd.exe".into());
        let id = ident();
        transport
            .spawn(&id, Some(root.as_path()))
            .expect("native cmd spawn");
        let mut killer = transport.live.get(&key(&id)).unwrap().child.clone_killer();
        transport
            .write_input(&id, "\u{1b}[1;1R")
            .expect("answer CPR");
        let echo = "@echo cwd=%CD%";
        transport
            .write_input(&id, &format!("{}\r\n", echo))
            .expect("write probe");
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut seen = String::new();
        while Instant::now() < deadline {
            let bytes = transport
                .live
                .get(&key(&id))
                .unwrap()
                .signals
                .output
                .lock()
                .unwrap()
                .bytes
                .clone();
            seen = String::from_utf8_lossy(&bytes.iter().copied().collect::<Vec<u8>>()).to_string();
            if seen
                .split_once(echo)
                .is_some_and(|(_, a)| a.contains(&expected))
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = killer.kill();
        transport.dispose(&id);
        let _ = std::fs::remove_dir_all(&root);
        // Only what follows the terminal's own echo is the child's answer.
        let answer = seen
            .split_once(echo)
            .map(|(_, rest)| rest.to_string())
            .unwrap_or_default();
        assert!(
            answer.contains(&expected),
            "the child did not run in its project root; it answered: {answer:?}"
        );
    }

    #[test]
    #[cfg(windows)]
    fn native_close_and_dispose_finish_when_the_reader_is_backpressured() {
        use std::time::{Duration, Instant};
        let mut transport = PtyTransport::new("cmd.exe".into());
        let id = ident();
        transport.spawn(&id, None).expect("native cmd spawn");
        let mut killer = transport.live.get(&key(&id)).unwrap().child.clone_killer();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            // Synthetic terminal CPR, not application logic or model input.
            transport.write_input(&id, "\u{1b}[1;1R").unwrap();
            let command = format!("for /L %i in (1,1,30000) do @echo {}\r\n", "x".repeat(80));
            transport.write_input(&id, &command).unwrap();
            let deadline = Instant::now() + Duration::from_secs(12);
            let threshold = limits::MAX_PENDING_OUTPUT_BYTES - limits::MAX_OUTPUT_CHUNK_BYTES;
            let mut saturated = false;
            while Instant::now() < deadline {
                let bytes = transport
                    .live
                    .get(&key(&id))
                    .unwrap()
                    .signals
                    .output
                    .lock()
                    .unwrap()
                    .bytes
                    .len();
                if bytes > threshold {
                    saturated = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            transport.request_close(&id).ok();
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut reaped = false;
            while Instant::now() < deadline {
                if transport.try_exit_status(&id) == Some(true) {
                    reaped = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            transport.dispose(&id);
            done_tx
                .send((saturated, reaped, transport.owned_count()))
                .ok();
        });
        let outcome = done_rx.recv_timeout(Duration::from_secs(22));
        if outcome.is_err() {
            let _ = killer.kill();
        }
        let (saturated, reaped, remaining) =
            outcome.expect("native close/dispose exceeded 22 seconds");
        worker.join().unwrap();
        assert!(
            saturated,
            "must actually reach backpressure before testing disposal"
        );
        assert!(reaped, "must observe child exit");
        assert_eq!(remaining, 0);
    }

    #[test]
    #[cfg(windows)]
    fn shutdown_reaps_live_children_rather_than_abandoning_them() {
        use std::time::Duration;
        // Application exit with children still running and output still
        // arriving â€” the teardown path a per-process close never reaches.
        let mut transport = PtyTransport::new("cmd.exe".into());
        let mut ids = Vec::new();
        for index in 0..2 {
            let id = HostControlIdentity {
                project_id: "nous".into(),
                session_id: "s1".into(),
                execution_id: format!("e{index}"),
            };
            transport.spawn(&id, None).expect("native cmd spawn");
            transport.write_input(&id, "\u{1b}[1;1R").unwrap();
            let command = format!("for /L %i in (1,1,20000) do @echo {}\r\n", "y".repeat(80));
            transport.write_input(&id, &command).unwrap();
            ids.push(id);
        }
        // Let output accumulate against an undrained queue.
        std::thread::sleep(Duration::from_millis(300));

        let unreaped = transport.shutdown(Duration::from_secs(10));

        assert!(
            unreaped.is_empty(),
            "shutdown must observe each exit, not assume it: {unreaped:?}"
        );
        assert_eq!(transport.owned_count(), 0);
    }

    #[test]
    #[cfg(windows)]
    fn supervisor_observes_native_exit_and_releases_ownership() {
        use crate::host::Host;
        use crate::supervisor::{Emission, Supervisor};
        use std::time::{Duration, Instant};
        let mut transport = PtyTransport::new("cmd.exe".into());
        let id = ident();
        let (pid, token) = transport.spawn(&id, None).expect("native cmd spawn");
        let mut host = Host::new(uuid::Uuid::new_v4());
        host.registry_mut()
            .admit_new(id.clone(), pid, token)
            .unwrap();
        let mut supervisor = Supervisor::new();
        transport.write_input(&id, "\u{1b}[1;1R").unwrap();
        // Plain `exit` ends the interactive cmd process; `/b` would only
        // leave a batch context and keep the shell alive.
        transport.write_input(&id, "exit 7\r\n").unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut exited = false;
        let mut reap_seen = false;
        while Instant::now() < deadline {
            reap_seen |= transport.try_exit_status(&id) == Some(true);
            exited |= supervisor
                .poll(&mut host, &mut transport, Instant::now())
                .iter()
                .any(|emission| {
                    matches!(emission,
                    Emission::Event(event) if event.event == crate::contract::Event::Exited)
                });
            if exited {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let slots = host.registry().occupied_slots();
        let remaining = transport.owned_count();
        // Cleanup precedes assertions so a failed proof cannot orphan its child.
        transport.shutdown(Duration::from_secs(5));
        assert!(
            exited,
            "the production supervisor must observe native process exit \
             (child reap observed: {reap_seen})"
        );
        assert_eq!(slots, 0);
        assert_eq!(remaining, 0);
    }

    #[test]
    fn start_tokens_are_unique_per_launch() {
        let a = next_start_token();
        let b = next_start_token();
        assert_ne!(a, b, "a recycled PID must not resolve to the same identity");
    }
}
