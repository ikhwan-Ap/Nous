//! The observation loop: turns what the transport saw into contract events.
//!
//! FROZEN terminal lane (US-25): kept for the official claude CLI in a terminal;
//! do not extend. Claude on the desk runs over ACP via claude-agent-acp
//! (`acp/harnesses/claude.rs`).
//!
//! Requests travel down through [`crate::host::Host`]; observations travel back
//! up through here. The separation matters because the two directions have
//! different truth rules. A request can be answered the moment it is admitted.
//! An observation may only be reported once it has actually been seen.
//!
//! Three of those rules are easy to violate and are enforced by tests:
//!
//! 1. **EOF is not a reap.** The reader seeing end-of-file means the process
//!    closed its side of the PTY. The process may still be alive. The slot is
//!    released only after `try_wait` reports an exit.
//! 2. **Overflow is not EOF.** Losing output past the byte budget is reported
//!    as `output_overflow` with a sequence gap, never as a clean end of stream.
//! 3. **A missed deadline is not a kill.** A close that exceeds its deadline is
//!    reported as `transport_failed` and ownership is retained; the host does
//!    not escalate into termination on its own.
//!
//! The loop drains unconditionally. Whether a window is focused, visible, or
//! even present is not an input here: a renderer that stops reading must not be
//! able to stall the reader thread it is backpressuring.

use crate::contract::{Event, EventDetail, EventEnvelope, HostControlIdentity, CONTRACT_VERSION};
use crate::pty::PtySignal;
#[cfg(test)]
use crate::state::TransportState;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::{Duration, Instant};
use uuid::Uuid;

/// How long a `close_requested` process may take to be observed reaped before
/// the host reports a transport failure. Ownership is retained past this.
pub const CLOSE_REAP_DEADLINE: Duration =
    Duration::from_secs(crate::contract::limits::CLOSE_REAP_DEADLINE_SECS);

/// How long a launched process may stay `starting` before the silence is
/// reported. The report says only that nothing was observed within the
/// contract ceiling — an unanswered terminal query looks identical to a hung
/// CLI, so this is never escalated into a close or a kill.
pub const STARTUP_DEADLINE: Duration =
    Duration::from_secs(crate::contract::limits::STARTUP_DEADLINE_SECS);

/// How long an accepted `interrupt` may go unconfirmed before the host says so.
///
/// Expiry is not success. It is never escalated into a kill or a close: the
/// contract keeps ownership so the user's own explicit close stays available.
pub const INTERRUPT_DEADLINE: Duration =
    Duration::from_secs(crate::contract::limits::INTERRUPT_DEADLINE_SECS);

/// One chunk of terminal output for the renderer.
///
/// Transport-only. This crosses the IPC boundary to the local window and is
/// never persisted, logged, or turned into lifecycle evidence.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OutputFrame {
    #[serde(rename = "hostEpoch")]
    pub host_epoch: Uuid,
    pub identity: HostControlIdentity,
    pub incarnation: Uuid,
    pub sequence: u64,
    pub text: String,
}

/// What one poll produced, in the order it was observed.
#[derive(Debug, Clone, PartialEq)]
pub enum Emission {
    Output(OutputFrame),
    Event(EventEnvelope),
}

/// What the supervisor needs from the process layer.
///
/// Separated from [`crate::host::ProcessTransport`] because these are
/// observations, not commands, and because it lets the loop be tested against
/// a transport that never touches the operating system.
pub trait ProcessObserver {
    /// Non-blocking. An empty result means nothing new, never an exit.
    fn drain_signals(&mut self, identity: &HostControlIdentity) -> Option<Vec<PtySignal>>;
    /// `Some(true)` only when an exit was actually observed.
    fn try_exit_status(&mut self, identity: &HostControlIdentity) -> Option<bool>;
    /// The exit was observed but the reader has not finished: close the
    /// host's own side of the terminal so the reader can reach its end.
    ///
    /// ConPTY reports no EOF while the host still holds the pseudoconsole
    /// open, so without this step the reader outlives every observed exit
    /// and the two-fact reap never completes.
    fn finalize_reader(&mut self, identity: &HostControlIdentity);
    /// Release the PTY. Only valid after the exit was observed.
    fn dispose(&mut self, identity: &HostControlIdentity);
}

/// Decodes PTY bytes into text across chunk boundaries.
///
/// A 16 KiB read can split a multi-byte character. Decoding each chunk
/// independently would corrupt it, so the trailing partial sequence is held
/// until the bytes that complete it arrive.
#[derive(Default)]
struct StreamingUtf8 {
    partial: Vec<u8>,
}

impl StreamingUtf8 {
    fn decode(&mut self, bytes: &[u8]) -> String {
        let mut pending = std::mem::take(&mut self.partial);
        pending.extend_from_slice(bytes);
        let mut remaining = pending.as_slice();
        let mut text = String::new();
        while !remaining.is_empty() {
            match std::str::from_utf8(remaining) {
                Ok(valid) => {
                    text.push_str(valid);
                    break;
                }
                Err(error) => {
                    let valid = error.valid_up_to();
                    text.push_str(
                        std::str::from_utf8(&remaining[..valid]).expect("valid UTF-8 prefix"),
                    );
                    match error.error_len() {
                        Some(len) => {
                            text.push('\u{fffd}');
                            remaining = &remaining[valid + len..];
                        }
                        None => {
                            self.partial.extend_from_slice(&remaining[valid..]);
                            break;
                        }
                    }
                }
            }
        }
        text
    }

    fn finish(&mut self) -> String {
        if self.partial.is_empty() {
            return String::new();
        }
        self.partial.clear();
        "\u{fffd}".into()
    }
}

type OwnerKey = (String, String, String);

fn key(id: &HostControlIdentity) -> OwnerKey {
    (
        id.project_id.clone(),
        id.session_id.clone(),
        id.execution_id.clone(),
    )
}

/// Per-process observation state the registry has no reason to hold.
#[derive(Default)]
struct Watch {
    decoder: StreamingUtf8,
    /// Set when `close` was accepted, so the reap deadline can be judged.
    closing_since: Option<Instant>,
    /// Reported once. A slow close is one failure, not one per poll.
    close_failure_reported: bool,
    /// Set when a launch was accepted, so the startup deadline can be judged.
    launched_since: Option<Instant>,
    /// Reported once. A silent startup is one report, not one per poll.
    startup_timeout_reported: bool,
    /// Set when an interrupt was accepted, so its confirmation deadline can be
    /// judged. Never rearmed while outstanding: repeated presses are
    /// impatience, and rearming would let them postpone the report forever.
    interrupted_since: Option<Instant>,
    /// Reported once. An unconfirmed interrupt is one report, not one per poll.
    interrupt_unconfirmed_reported: bool,
    /// The reader is finished; only the reap is still outstanding.
    reader_ended: bool,
}

#[derive(Default)]
pub struct Supervisor {
    watches: HashMap<OwnerKey, Watch>,
}

impl Supervisor {
    pub fn new() -> Self {
        Self::default()
    }

    /// Note that a close was requested, starting its reap deadline.
    pub fn close_requested(&mut self, identity: &HostControlIdentity, now: Instant) {
        let watch = self.watches.entry(key(identity)).or_default();
        if watch.closing_since.is_none() {
            watch.closing_since = Some(now);
        }
    }

    /// Note that an interrupt was accepted, starting its confirmation deadline.
    ///
    /// A second request while one is outstanding does not restart the clock.
    pub fn interrupt_requested(&mut self, identity: &HostControlIdentity, now: Instant) {
        let watch = self.watches.entry(key(identity)).or_default();
        if watch.interrupted_since.is_none() {
            watch.interrupted_since = Some(now);
        }
    }

    /// Note that a launch was accepted, starting the startup deadline.
    pub fn launch_requested(&mut self, identity: &HostControlIdentity, now: Instant) {
        let watch = self.watches.entry(key(identity)).or_default();
        if watch.launched_since.is_none() {
            watch.launched_since = Some(now);
        }
    }

    /// Promote a launch the service observed reaching its CLI.
    ///
    /// This is the producer `startup_ready` never had. Every `set_state(…,
    /// Ready)` in this crate previously lived behind `#[cfg(test)]`, and
    /// [`crate::ownership`] starts every process `Starting`, so the startup
    /// deadline below was the only outcome a real launch could reach — a
    /// healthy CLI and a hung one both reported `startup_timeout`.
    ///
    /// The observation is correlated, never inferred: the caller learns it from
    /// the service, which saw a start-context pickup that only a CLI this host
    /// spawned can make. Nothing here reads terminal bytes.
    ///
    /// Returns the one event to publish, or `None` when there is nothing to
    /// promote. Two exclusions, matching the startup deadline exactly: a
    /// process this host does not own is not ours to report, and a process
    /// already past `starting` (ready, closing, failed) has either reported
    /// readiness or moved to a phase whose own path owns reporting.
    pub fn readiness_observed(
        &mut self,
        host: &mut crate::host::Host,
        identity: &HostControlIdentity,
    ) -> Option<Emission> {
        let epoch = host.epoch();
        let process = host.registry().get(identity)?;
        if process.state != crate::state::TransportState::Starting {
            return None;
        }
        let incarnation = process.incarnation;
        host.registry_mut()
            .set_state(identity, crate::state::TransportState::Ready);
        Some(Emission::Event(event(
            epoch,
            identity,
            incarnation,
            Event::StartupReady,
            None,
            // No detail: readiness is a plain observation. The detail vocabulary
            // carries deadlines and faults, and this is neither.
            None,
        )))
    }

    /// Drain every owned process once and report what was observed.
    ///
    /// Unconditional by design: renderer state is not consulted.
    pub fn poll(
        &mut self,
        host: &mut crate::host::Host,
        observer: &mut dyn ProcessObserver,
        now: Instant,
    ) -> Vec<Emission> {
        let epoch = host.epoch();
        let mut emissions = Vec::new();
        // Snapshot first: the loop mutates the registry, and an owned process
        // may be released within it.
        let owned: Vec<HostControlIdentity> = host.registry().live_identities();

        for identity in owned {
            self.observe(&identity, epoch, host, observer, now, &mut emissions);
        }
        emissions
    }

    fn observe(
        &mut self,
        identity: &HostControlIdentity,
        epoch: Uuid,
        host: &mut crate::host::Host,
        observer: &mut dyn ProcessObserver,
        now: Instant,
        out: &mut Vec<Emission>,
    ) {
        let Some(signals) = observer.drain_signals(identity) else {
            return;
        };
        let watch = self.watches.entry(key(identity)).or_default();

        for signal in signals {
            match signal {
                PtySignal::Output(bytes) => {
                    let len = bytes.len();
                    let text = watch.decoder.decode(&bytes);
                    let Some(process) = host.registry_mut().get_mut(identity) else {
                        return;
                    };
                    // Registry accounting and the reader's byte budget describe
                    // the same bytes; they are debited here and credited on the
                    // same pass, so the two cannot drift apart.
                    if !process.buffer_output(len) {
                        process.next_sequence(); // Missing frame; never emitted.
                        let sequence = process.next_sequence();
                        out.push(Emission::Event(event(
                            epoch,
                            identity,
                            process.incarnation,
                            Event::OutputOverflow,
                            Some(sequence),
                            Some(EventDetail::BufferLimit),
                        )));
                        continue;
                    }
                    process.drain_output(len);
                    // An incomplete trailing character yields no text yet; do
                    // not spend a sequence number on an empty frame.
                    if text.is_empty() {
                        continue;
                    }
                    emit_text(epoch, process, &text, out);
                }
                PtySignal::Overflow => {
                    watch.reader_ended = true;
                    let Some(process) = host.registry_mut().get_mut(identity) else {
                        return;
                    };
                    // Force the overflow flag even if the accounting above has
                    // room: the reader already dropped bytes.
                    process.buffer_output(crate::contract::limits::MAX_OUTPUT_CHUNK_BYTES + 1);
                    process.next_sequence(); // Missing frame; never emitted.
                    let sequence = process.next_sequence();
                    out.push(Emission::Event(event(
                        epoch,
                        identity,
                        process.incarnation,
                        Event::OutputOverflow,
                        Some(sequence),
                        Some(EventDetail::BufferLimit),
                    )));
                }
                PtySignal::Eof => {
                    // The process closed its side of the PTY. That is not an
                    // exit, so nothing is reported and no slot is freed.
                    watch.reader_ended = true;
                }
                PtySignal::ReadFailed => {
                    watch.reader_ended = true;
                    let Some(process) = host.registry_mut().get_mut(identity) else {
                        return;
                    };
                    let incarnation = process.incarnation;
                    out.push(Emission::Event(event(
                        epoch,
                        identity,
                        incarnation,
                        Event::TransportFailed,
                        None,
                        Some(EventDetail::TransportError),
                    )));
                    process.transport_failed = true;
                }
            }
        }

        if watch.reader_ended {
            let tail = watch.decoder.finish();
            if let Some(process) = host.registry_mut().get_mut(identity) {
                emit_text(epoch, process, &tail, out);
            }
        }
        // Reaping the child does not imply its reader has delivered the tail.
        // Keep polling until both facts are observed, so disposal loses no bytes.
        let reaped = observer.try_exit_status(identity) == Some(true);
        if reaped && !watch.reader_ended {
            // The child is gone; only the host's own handle keeps the reader
            // blocked. Releasing it lets the queued tail drain on later polls.
            observer.finalize_reader(identity);
        }
        if reaped && watch.reader_ended {
            let incarnation = match host.registry().get(identity) {
                Some(process) => process.incarnation,
                None => return,
            };
            out.push(Emission::Event(event(
                epoch,
                identity,
                incarnation,
                Event::Exited,
                None,
                Some(EventDetail::ProcessExit),
            )));
            host.registry_mut().release_reaped(identity);
            observer.dispose(identity);
            self.watches.remove(&key(identity));
            return;
        }

        // A close that outlives its deadline is a reported failure, never an
        // escalation: the process is still owned and still alive.
        let watch = self.watches.entry(key(identity)).or_default();
        if let Some(since) = watch.closing_since {
            if !watch.close_failure_reported && now.duration_since(since) > CLOSE_REAP_DEADLINE {
                watch.close_failure_reported = true;
                if let Some(process) = host.registry().get(identity) {
                    out.push(Emission::Event(event(
                        epoch,
                        identity,
                        process.incarnation,
                        Event::TransportFailed,
                        None,
                        Some(EventDetail::DeadlineExpired),
                    )));
                }
            }
        }

        // An interrupt whose confirmation deadline expires reports exactly
        // that: no confirmation was observed. Expiry is not success and is
        // never escalated into a kill or a close: the process stays owned so
        // the user can still close it deliberately. Already-completed side
        // effects are not undone by anything here.
        if let Some(since) = watch.interrupted_since {
            if !watch.interrupt_unconfirmed_reported
                && now.duration_since(since) > INTERRUPT_DEADLINE
            {
                // Two exclusions, for two different reasons.
                //
                // `reaped`: the process has been observed exiting even if its
                // tail has not finished draining, so its state is still
                // `Ready` here. The turn did stop — the whole process did.
                // Reading the registry state would report the opposite.
                //
                // `Closing`: the user already took the further action the
                // contract points them to, and the close path owns reporting
                // from there. This matches the startup deadline directly
                // below, which excludes `Closing` for the same reason.
                if let Some(process) = host.registry().get(identity) {
                    if !reaped && process.state != crate::state::TransportState::Closing {
                        watch.interrupt_unconfirmed_reported = true;
                        out.push(Emission::Event(event(
                            epoch,
                            identity,
                            process.incarnation,
                            Event::InterruptUnconfirmed,
                            None,
                            Some(EventDetail::DeadlineExpired),
                        )));
                    }
                }
            }
        }

        // A startup that outlives its deadline is reported once and only says
        // that nothing was observed: an unanswered terminal query looks
        // identical to a hung CLI, so this never escalates into a close.
        if let Some(since) = watch.launched_since {
            if !watch.startup_timeout_reported && now.duration_since(since) > STARTUP_DEADLINE {
                if let Some(process) = host.registry().get(identity) {
                    // Readiness ends the deadline; only a still-starting
                    // process can time out.
                    if process.state == crate::state::TransportState::Starting {
                        watch.startup_timeout_reported = true;
                        out.push(Emission::Event(event(
                            epoch,
                            identity,
                            process.incarnation,
                            Event::StartupTimeout,
                            None,
                            Some(EventDetail::DeadlineExpired),
                        )));
                    }
                }
            }
        }
    }
}

fn emit_text(
    epoch: Uuid,
    process: &mut crate::ownership::OwnedProcess,
    mut text: &str,
    out: &mut Vec<Emission>,
) {
    while !text.is_empty() {
        let mut end = text
            .len()
            .min(crate::contract::limits::MAX_OUTPUT_CHUNK_BYTES);
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        out.push(Emission::Output(OutputFrame {
            host_epoch: epoch,
            identity: process.identity.clone(),
            incarnation: process.incarnation,
            sequence: process.next_sequence(),
            text: text[..end].into(),
        }));
        text = &text[end..];
    }
}

fn event(
    epoch: Uuid,
    identity: &HostControlIdentity,
    incarnation: Uuid,
    event: Event,
    sequence: Option<u64>,
    detail: Option<EventDetail>,
) -> EventEnvelope {
    EventEnvelope {
        contract_version: CONTRACT_VERSION.to_string(),
        host_epoch: epoch,
        identity: identity.clone(),
        incarnation,
        event,
        sequence,
        detail,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::Host;

    fn ident(execution: &str) -> HostControlIdentity {
        HostControlIdentity {
            project_id: "nous".into(),
            session_id: "s1".into(),
            execution_id: execution.into(),
        }
    }

    /// A transport that reports exactly what a test scripted, so observation
    /// rules can be asserted without an operating system process.
    #[derive(Default)]
    struct ScriptedObserver {
        /// One entry per poll, consumed front to back.
        signals: HashMap<OwnerKey, std::collections::VecDeque<Vec<PtySignal>>>,
        exited: HashMap<OwnerKey, bool>,
        finalized: Vec<HostControlIdentity>,
        disposed: Vec<HostControlIdentity>,
    }

    impl ScriptedObserver {
        fn queue(&mut self, id: &HostControlIdentity, polls: Vec<Vec<PtySignal>>) {
            self.signals.insert(key(id), polls.into());
        }
        fn exits(&mut self, id: &HostControlIdentity) {
            self.exited.insert(key(id), true);
        }
    }

    impl ProcessObserver for ScriptedObserver {
        fn drain_signals(&mut self, id: &HostControlIdentity) -> Option<Vec<PtySignal>> {
            let queued = self.signals.get_mut(&key(id))?;
            Some(queued.pop_front().unwrap_or_default())
        }
        fn try_exit_status(&mut self, id: &HostControlIdentity) -> Option<bool> {
            match self.exited.get(&key(id)) {
                Some(true) => Some(true),
                _ => None,
            }
        }
        fn finalize_reader(&mut self, id: &HostControlIdentity) {
            self.finalized.push(id.clone());
        }
        fn dispose(&mut self, id: &HostControlIdentity) {
            self.disposed.push(id.clone());
        }
    }

    /// Register a live owned process without going through admission.
    fn owned(host: &mut Host, execution: &str) -> Uuid {
        let id = ident(execution);
        let incarnation = host.registry_mut().admit_new(id.clone(), 4242, 7).unwrap();
        host.registry_mut().set_state(&id, TransportState::Ready);
        incarnation
    }

    fn host() -> Host {
        let mut h = Host::new(Uuid::new_v4());
        h.authorize_window();
        h
    }

    fn events_of(emissions: &[Emission]) -> Vec<Event> {
        emissions
            .iter()
            .filter_map(|e| match e {
                Emission::Event(ev) => Some(ev.event),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn output_is_decoded_and_numbered_in_order() {
        let mut host = host();
        let incarnation = owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(
            &id,
            vec![vec![
                PtySignal::Output(b"first".to_vec()),
                PtySignal::Output(b"second".to_vec()),
            ]],
        );

        let mut supervisor = Supervisor::new();
        let out = supervisor.poll(&mut host, &mut observer, Instant::now());

        let frames: Vec<&OutputFrame> = out
            .iter()
            .filter_map(|e| match e {
                Emission::Output(f) => Some(f),
                _ => None,
            })
            .collect();
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0].text, "first");
        assert_eq!(frames[0].sequence, 0);
        assert_eq!(frames[1].text, "second");
        assert_eq!(frames[1].sequence, 1);
        assert_eq!(frames[0].incarnation, incarnation);
    }

    #[test]
    fn a_character_split_across_reads_is_not_corrupted() {
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        // "é" is 0xC3 0xA9; the read boundary falls between them.
        let mut observer = ScriptedObserver::default();
        observer.queue(
            &id,
            vec![
                vec![PtySignal::Output(vec![b'a', 0xC3])],
                vec![PtySignal::Output(vec![0xA9, b'b'])],
            ],
        );

        let mut supervisor = Supervisor::new();
        let first = supervisor.poll(&mut host, &mut observer, Instant::now());
        let second = supervisor.poll(&mut host, &mut observer, Instant::now());

        let text: String = first
            .iter()
            .chain(second.iter())
            .filter_map(|e| match e {
                Emission::Output(f) => Some(f.text.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(text, "aéb", "a split character must not become garbage");
    }

    #[test]
    fn incomplete_utf8_tail_is_flushed_before_exit() {
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(
            &id,
            vec![vec![PtySignal::Output(vec![0xe2, 0x82]), PtySignal::Eof]],
        );
        observer.exits(&id);
        let out = Supervisor::new().poll(&mut host, &mut observer, Instant::now());
        assert!(matches!(out.first(), Some(Emission::Output(frame)) if frame.text == "\u{fffd}"));
        assert!(matches!(out.last(), Some(Emission::Event(ev)) if ev.event == Event::Exited));
    }

    /// Register a process that is still starting: admitted, never marked ready.
    fn starting(host: &mut Host, execution: &str) -> Uuid {
        let id = ident(execution);
        host.registry_mut().admit_new(id, 4242, 7).unwrap()
    }

    #[test]
    fn a_silent_startup_times_out_once_and_keeps_the_slot() {
        let mut host = host();
        starting(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(&id, vec![vec![], vec![], vec![]]);
        let mut supervisor = Supervisor::new();
        let t0 = Instant::now();
        supervisor.launch_requested(&id, t0);

        // Within the deadline: silence is not yet a timeout.
        let early = supervisor.poll(&mut host, &mut observer, t0 + Duration::from_secs(29));
        assert!(
            early.is_empty(),
            "no timeout may be reported before the deadline"
        );

        let late = supervisor.poll(&mut host, &mut observer, t0 + Duration::from_secs(31));
        assert!(matches!(late.as_slice(), [Emission::Event(ev)]
            if ev.event == Event::StartupTimeout && ev.detail == Some(EventDetail::DeadlineExpired)));

        // Reported once, ownership retained, never escalated into a close.
        let again = supervisor.poll(&mut host, &mut observer, t0 + Duration::from_secs(60));
        assert!(
            again.is_empty(),
            "a slow startup is one report, not one per poll"
        );
        assert_eq!(host.registry().occupied_slots(), 1);
        assert!(observer.disposed.is_empty());
    }

    #[test]
    fn an_unconfirmed_interrupt_is_reported_without_escalating() {
        // The contract's hardest interrupt rule: expiry is not success, and it
        // is never silently upgraded into a kill or a close. The user asked for
        // a turn to stop; all the host can honestly say is that it never saw it
        // stop. Ownership stays, so the user can still close explicitly.
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(&id, vec![vec![], vec![], vec![]]);
        let mut supervisor = Supervisor::new();
        let t0 = Instant::now();
        supervisor.interrupt_requested(&id, t0);

        let early = supervisor.poll(&mut host, &mut observer, t0 + Duration::from_secs(4));
        assert!(early.is_empty(), "the deadline has not expired yet");

        let late = supervisor.poll(&mut host, &mut observer, t0 + Duration::from_secs(6));
        assert!(
            matches!(late.as_slice(), [Emission::Event(ev)]
                if ev.event == Event::InterruptUnconfirmed
                    && ev.detail == Some(EventDetail::DeadlineExpired)),
            "an expired interrupt reports unconfirmed, not stopped: {late:?}"
        );

        let again = supervisor.poll(&mut host, &mut observer, t0 + Duration::from_secs(60));
        assert!(
            again.is_empty(),
            "an unconfirmed interrupt is one report, not one per poll"
        );
        // The load-bearing assertion: nothing was killed, closed, or released.
        assert_eq!(host.registry().occupied_slots(), 1);
        assert!(observer.disposed.is_empty(), "interrupt is not a kill");
        assert_eq!(
            host.registry().get(&id).map(|p| p.state),
            Some(TransportState::Ready),
            "an unconfirmed interrupt must not move the process toward closing"
        );
    }

    #[test]
    fn a_second_interrupt_does_not_restart_the_confirmation_deadline() {
        // Pressing interrupt again while one is outstanding is impatience, not
        // a new turn to confirm. Rearming would let a user postpone the report
        // indefinitely by pressing repeatedly.
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(&id, vec![vec![], vec![]]);
        let mut supervisor = Supervisor::new();
        let t0 = Instant::now();
        supervisor.interrupt_requested(&id, t0);
        supervisor.interrupt_requested(&id, t0 + Duration::from_secs(4));

        let out = supervisor.poll(&mut host, &mut observer, t0 + Duration::from_secs(6));
        assert!(
            matches!(out.as_slice(), [Emission::Event(ev)]
                if ev.event == Event::InterruptUnconfirmed),
            "the deadline runs from the first request: {out:?}"
        );
    }

    #[test]
    fn a_process_reaped_with_its_tail_still_draining_reports_no_unconfirmed_interrupt() {
        // The dangerous window, and the reason the registry state cannot be
        // the predicate here. A reap needs two facts: the exit AND the reader
        // finishing. Between them the process is observed dead while its
        // registry state is still `Ready`. Reporting "we never saw the turn
        // stop" in that gap contradicts the exit reported one poll later.
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        // Poll 1: exit observed, reader still parked. Poll 2: tail arrives.
        observer.queue(&id, vec![vec![], vec![PtySignal::Eof]]);
        observer.exits(&id);
        let mut supervisor = Supervisor::new();
        let t0 = Instant::now();
        supervisor.interrupt_requested(&id, t0);

        // The deadline crosses on the poll where the reap is still half-known.
        let during = supervisor.poll(&mut host, &mut observer, t0 + Duration::from_secs(6));
        let mid: Vec<Event> = events_of(&during);
        assert!(
            !mid.contains(&Event::InterruptUnconfirmed),
            "a process observed exiting did not fail to be interrupted: {mid:?}"
        );

        let after = supervisor.poll(&mut host, &mut observer, t0 + Duration::from_secs(7));
        let end: Vec<Event> = events_of(&after);
        assert!(
            end.contains(&Event::Exited),
            "the reap is still reported once the tail drains: {end:?}"
        );
        assert!(
            !end.contains(&Event::InterruptUnconfirmed),
            "nor is it reported after the reap completes: {end:?}"
        );
    }

    #[test]
    fn a_closed_process_reports_no_unconfirmed_interrupt() {
        // The user interrupted, then closed. They already took the further
        // action the contract points them to, so the close path owns reporting
        // from here — exactly as a cancelled launch stops being a silent
        // startup. Two deadline reports for one stuck process is noise.
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(&id, vec![vec![]]);
        let mut supervisor = Supervisor::new();
        let t0 = Instant::now();
        supervisor.interrupt_requested(&id, t0);
        host.registry_mut().set_state(&id, TransportState::Closing);

        let out = supervisor.poll(&mut host, &mut observer, t0 + Duration::from_secs(6));
        assert!(
            !events_of(&out).contains(&Event::InterruptUnconfirmed),
            "a closing process is no longer an unconfirmed interrupt: {out:?}"
        );
    }

    #[test]
    fn a_cancelled_launch_reports_no_startup_timeout_while_closing() {
        // A user may close a hanging launch before its deadline; the close
        // path owns reporting from there, not the startup deadline.
        let mut host = host();
        starting(&mut host, "e1");
        let id = ident("e1");
        host.registry_mut().set_state(&id, TransportState::Closing);
        let mut observer = ScriptedObserver::default();
        observer.queue(&id, vec![vec![]]);
        let mut supervisor = Supervisor::new();
        let t0 = Instant::now();
        supervisor.launch_requested(&id, t0);
        let out = supervisor.poll(&mut host, &mut observer, t0 + Duration::from_secs(31));
        assert!(
            out.is_empty(),
            "a closing process is no longer a silent startup"
        );
    }

    #[test]
    fn a_process_that_became_ready_never_reports_startup_timeout() {
        let mut host = host();
        owned(&mut host, "e1"); // helper marks the process Ready
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(&id, vec![vec![]]);
        let mut supervisor = Supervisor::new();
        let t0 = Instant::now();
        supervisor.launch_requested(&id, t0);
        let out = supervisor.poll(&mut host, &mut observer, t0 + Duration::from_secs(120));
        assert!(out.is_empty(), "readiness ends the startup deadline");
    }

    #[test]
    fn an_observed_pickup_promotes_the_launch_and_reports_readiness_once() {
        // `startup_ready` had no producer: every `set_state(…, Ready)` lived in
        // a test, so `startup_timeout` was the only reachable outcome of a real
        // launch and a healthy CLI looked exactly like a hung one.
        //
        // The observation is correlated, not inferred from terminal text: only
        // a CLI this host spawned can collect its start context, so the service
        // reporting that collection proves the process launched and ran its
        // SessionStart hook.
        let mut host = host();
        starting(&mut host, "e1");
        let id = ident("e1");
        let mut supervisor = Supervisor::new();
        let t0 = Instant::now();
        supervisor.launch_requested(&id, t0);

        let emitted = supervisor.readiness_observed(&mut host, &id);
        let Some(Emission::Event(envelope)) = emitted else {
            panic!("an observed pickup must report readiness: {emitted:?}");
        };
        assert_eq!(envelope.event, Event::StartupReady);
        assert_eq!(
            envelope.detail, None,
            "readiness is an observation, not a deadline or a fault"
        );
        assert_eq!(envelope.identity, id);
        assert_eq!(
            host.registry().get(&id).map(|p| p.state),
            Some(TransportState::Ready),
            "the promotion is what ends the startup deadline"
        );

        // Once. A second observation for the same incarnation must not report a
        // second readiness — the process is already ready.
        assert!(supervisor.readiness_observed(&mut host, &id).is_none());

        // And the deadline is genuinely over.
        let mut observer = ScriptedObserver::default();
        observer.queue(&id, vec![vec![]]);
        let out = supervisor.poll(&mut host, &mut observer, t0 + Duration::from_secs(120));
        assert!(
            out.is_empty(),
            "a ready process never reports a startup timeout"
        );
    }

    #[test]
    fn readiness_is_refused_for_anything_this_host_does_not_own_and_starting() {
        let mut host = host();
        let mut supervisor = Supervisor::new();
        // Nothing owned at all: there is no process to promote, and inventing
        // one would report readiness for a launch that never happened.
        assert!(supervisor
            .readiness_observed(&mut host, &ident("ghost"))
            .is_none());

        // Owned but already closing: the user took a further action and the
        // close path owns reporting from there, exactly as the startup deadline
        // excludes `Closing`.
        starting(&mut host, "e1");
        let id = ident("e1");
        host.registry_mut().set_state(&id, TransportState::Closing);
        assert!(supervisor.readiness_observed(&mut host, &id).is_none());
        assert_eq!(
            host.registry().get(&id).map(|p| p.state),
            Some(TransportState::Closing),
            "a refused promotion must not rewrite the state it declined to change"
        );
    }

    #[test]
    fn an_observed_reap_with_a_parked_reader_finalizes_the_terminal_before_disposal() {
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        // Poll 1: exit observed, reader still parked (no end signal yet).
        // Poll 2: the released reader delivers its end.
        observer.queue(&id, vec![vec![], vec![PtySignal::Eof]]);
        observer.exits(&id);
        let mut supervisor = Supervisor::new();
        let first = supervisor.poll(&mut host, &mut observer, Instant::now());
        assert!(
            first.is_empty(),
            "no exit may be reported before the reader ends"
        );
        assert_eq!(observer.finalized, vec![id.clone()]);
        assert!(observer.disposed.is_empty());
        let second = supervisor.poll(&mut host, &mut observer, Instant::now());
        assert!(matches!(second.last(), Some(Emission::Event(ev)) if ev.event == Event::Exited));
        assert_eq!(observer.disposed, vec![id]);
    }

    #[test]
    fn observed_reap_does_not_discard_output_still_in_reader() {
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(
            &id,
            vec![
                vec![],
                vec![PtySignal::Output(b"last bytes".to_vec()), PtySignal::Eof],
            ],
        );
        observer.exits(&id);
        let mut supervisor = Supervisor::new();
        assert!(supervisor
            .poll(&mut host, &mut observer, Instant::now())
            .is_empty());
        assert!(observer.disposed.is_empty());
        let out = supervisor.poll(&mut host, &mut observer, Instant::now());
        assert!(matches!(out.first(), Some(Emission::Output(frame)) if frame.text == "last bytes"));
        assert!(matches!(out.last(), Some(Emission::Event(ev)) if ev.event == Event::Exited));
    }

    #[test]
    fn invalid_utf8_and_read_boundary_carry_stay_within_frame_limit() {
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(
            &id,
            vec![vec![PtySignal::Output(vec![0xff; 6000]), PtySignal::Eof]],
        );
        let out = Supervisor::new().poll(&mut host, &mut observer, Instant::now());
        let mut text = String::new();
        for emission in out {
            if let Emission::Output(frame) = emission {
                assert!(frame.text.len() <= crate::contract::limits::MAX_OUTPUT_CHUNK_BYTES);
                text.push_str(&frame.text);
            }
        }
        assert_eq!(text, "\u{fffd}".repeat(6000));
    }

    #[test]
    fn eof_alone_is_never_reported_as_an_exit() {
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(&id, vec![vec![PtySignal::Eof]]);
        // Deliberately no exit observation.

        let mut supervisor = Supervisor::new();
        let out = supervisor.poll(&mut host, &mut observer, Instant::now());

        assert!(
            !out.iter().any(|e| matches!(
                e,
                Emission::Event(EventEnvelope {
                    event: Event::Exited,
                    ..
                })
            )),
            "the process closed its PTY; that is not proof it exited"
        );
        assert_eq!(
            host.registry().occupied_slots(),
            1,
            "the slot is held until the reap is observed"
        );
        assert!(observer.disposed.is_empty());
    }

    #[test]
    fn an_observed_exit_releases_the_slot_and_disposes_once() {
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(&id, vec![vec![PtySignal::Eof], vec![]]);
        observer.exits(&id);

        let mut supervisor = Supervisor::new();
        let out = supervisor.poll(&mut host, &mut observer, Instant::now());

        let exits: Vec<&EventEnvelope> = out
            .iter()
            .filter_map(|e| match e {
                Emission::Event(ev) if ev.event == Event::Exited => Some(ev),
                _ => None,
            })
            .collect();
        assert_eq!(exits.len(), 1);
        assert_eq!(exits[0].detail, Some(EventDetail::ProcessExit));
        assert_eq!(host.registry().occupied_slots(), 0);
        assert_eq!(observer.disposed.len(), 1);

        // A second poll must not report the same exit again.
        let again = supervisor.poll(&mut host, &mut observer, Instant::now());
        assert!(again.is_empty());
        assert_eq!(observer.disposed.len(), 1);
    }

    #[test]
    fn overflow_reports_a_gap_and_is_not_an_end_of_stream() {
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(
            &id,
            vec![vec![
                PtySignal::Output(b"kept".to_vec()),
                PtySignal::Overflow,
            ]],
        );

        let mut supervisor = Supervisor::new();
        let out = supervisor.poll(&mut host, &mut observer, Instant::now());

        let overflow = out
            .iter()
            .find_map(|e| match e {
                Emission::Event(ev) if ev.event == Event::OutputOverflow => Some(ev),
                _ => None,
            })
            .expect("lost output must be announced");
        assert_eq!(overflow.detail, Some(EventDetail::BufferLimit));
        assert_eq!(
            overflow.sequence,
            Some(2),
            "sequence 1 is absent: the overflow marker follows the lost frame"
        );
        assert!(
            !out.iter().any(|e| matches!(
                e,
                Emission::Event(EventEnvelope {
                    event: Event::Exited,
                    ..
                })
            )),
            "overflow must never be reported as a clean end"
        );
        assert!(host.registry().get(&id).unwrap().has_overflowed());
    }

    #[test]
    fn a_read_failure_is_reported_as_transport_failure_not_exit() {
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(&id, vec![vec![PtySignal::ReadFailed]]);

        let mut supervisor = Supervisor::new();
        let out = supervisor.poll(&mut host, &mut observer, Instant::now());

        let failure = out
            .iter()
            .find_map(|e| match e {
                Emission::Event(ev) if ev.event == Event::TransportFailed => Some(ev),
                _ => None,
            })
            .expect("an I/O error must be reported");
        assert_eq!(failure.detail, Some(EventDetail::TransportError));
        assert_eq!(
            host.registry().state_of(&id),
            Some(TransportState::Ready),
            "read failure must not pretend the child was reaped"
        );
        assert!(host.registry().get(&id).unwrap().transport_failed);
    }

    #[test]
    fn read_failure_keeps_ownership_until_a_later_observed_reap() {
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(&id, vec![vec![PtySignal::ReadFailed], vec![]]);
        let mut supervisor = Supervisor::new();
        supervisor.poll(&mut host, &mut observer, Instant::now());
        assert_eq!(
            host.registry().occupied_slots(),
            1,
            "a read error is not a reap"
        );
        assert_eq!(
            host.registry_mut().admit_new(id.clone(), 999, 8),
            Err(crate::Refusal::NotOwned)
        );
        observer.exits(&id);
        let later = supervisor.poll(&mut host, &mut observer, Instant::now());
        assert!(later
            .iter()
            .any(|e| matches!(e, Emission::Event(ev) if ev.event == Event::Exited)));
        assert_eq!(observer.disposed, vec![id]);
        assert_eq!(host.registry().occupied_slots(), 0);
        assert!(supervisor.watches.is_empty());
    }

    #[test]
    fn a_close_that_misses_its_deadline_fails_without_killing() {
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        host.registry_mut().set_state(&id, TransportState::Closing);
        let mut observer = ScriptedObserver::default();
        observer.queue(&id, vec![vec![], vec![]]);
        // The process never exits.

        let start = Instant::now();
        let mut supervisor = Supervisor::new();
        supervisor.close_requested(&id, start);

        let early = supervisor.poll(&mut host, &mut observer, start + Duration::from_secs(9));
        assert!(early.is_empty(), "a slow close is not yet a failure");

        let late = supervisor.poll(
            &mut host,
            &mut observer,
            start + CLOSE_REAP_DEADLINE + Duration::from_secs(1),
        );
        let failure = late
            .iter()
            .find_map(|e| match e {
                Emission::Event(ev) if ev.event == Event::TransportFailed => Some(ev),
                _ => None,
            })
            .expect("an unreaped close must be reported");
        assert_eq!(failure.detail, Some(EventDetail::DeadlineExpired));
        assert_eq!(
            host.registry().occupied_slots(),
            1,
            "ownership is retained until the reap is observed"
        );
        assert!(
            observer.disposed.is_empty(),
            "the host must not escalate a slow close into a kill"
        );

        // Reported once, not once per poll.
        let repeat = supervisor.poll(
            &mut host,
            &mut observer,
            start + CLOSE_REAP_DEADLINE + Duration::from_secs(2),
        );
        assert!(repeat.is_empty());
    }

    #[test]
    fn a_poll_without_output_subscribers_still_returns_a_frame() {
        let mut host = host();
        owned(&mut host, "e1");
        let id = ident("e1");
        let mut observer = ScriptedObserver::default();
        observer.queue(&id, vec![vec![PtySignal::Output(b"x".to_vec())]]);

        let mut supervisor = Supervisor::new();
        let out = supervisor.poll(&mut host, &mut observer, Instant::now());
        assert_eq!(out.len(), 1);
    }

    #[test]
    fn an_unowned_identity_produces_nothing() {
        let mut host = host();
        let mut observer = ScriptedObserver::default();
        let mut supervisor = Supervisor::new();
        assert!(supervisor
            .poll(&mut host, &mut observer, Instant::now())
            .is_empty());
    }
}
