//! Real processes through a real PTY.
//!
//! Every test above this one used an injected transport, which proves the
//! decision path but never that a byte moved. These spawn an actual process on
//! this machine and assert on what came back.
//!
//! A trivial system binary is used rather than the coding CLI: the point here
//! is that the PTY layer works, and a test that needs a specific CLI installed,
//! authenticated, and network-reachable would prove less while failing more.
//! Driving the real CLI is separate, explicitly authorized work.

use nous_local_host::contract::{HostControlIdentity, Refusal};
use nous_local_host::host::ProcessTransport;
use nous_local_host::pty::{PtySignal, PtyTransport};
use std::time::{Duration, Instant};

fn ident(execution: &str) -> HostControlIdentity {
    HostControlIdentity {
        project_id: "nous".into(),
        session_id: "pty-live".into(),
        execution_id: execution.into(),
    }
}

/// A binary present on any install of the platform.
///
/// Deliberately not an interactive shell. Under ConPTY, `cmd.exe` opens by
/// emitting a cursor-position query (`ESC [ 6 n`) and waits for the terminal to
/// answer before it prints anything at all — including its prompt. A test that
/// spawned it would be asserting on terminal emulation, which this layer does
/// not do and should not start doing.
fn echo_binary() -> std::path::PathBuf {
    if cfg!(windows) {
        std::path::PathBuf::from("cmd.exe")
    } else {
        std::path::PathBuf::from("/bin/sh")
    }
}

/// Collect output until `needle` appears or the deadline passes.
///
/// Polling with a deadline rather than a fixed sleep: a fixed sleep is either
/// flaky or slow, and usually both.
fn wait_for_output(
    transport: &PtyTransport,
    id: &HostControlIdentity,
    needle: &str,
    timeout: Duration,
) -> String {
    let deadline = Instant::now() + timeout;
    let mut seen = String::new();
    while Instant::now() < deadline {
        if let Some(signals) = transport.drain_signals(id) {
            for signal in signals {
                if let PtySignal::Output(bytes) = signal {
                    seen.push_str(&String::from_utf8_lossy(&bytes));
                }
            }
        }
        if seen.contains(needle) {
            return seen;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    seen
}

/// Answer the cursor-position report a ConPTY shell asks for on startup.
///
/// `ESC [ 6 n` means "where is the cursor?", and `cmd.exe` waits for the reply
/// before printing anything, including its prompt. A real renderer answers it;
/// these tests do the minimum so the shell proceeds. This is test scaffolding —
/// the transport itself never interprets escape sequences, which is exactly why
/// it cannot answer this on its own.
fn answer_cursor_query(transport: &mut PtyTransport, id: &HostControlIdentity) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if let Some(signals) = transport.drain_signals(id) {
            for signal in signals {
                if let PtySignal::Output(bytes) = signal {
                    if String::from_utf8_lossy(&bytes).contains("\u{1b}[6n") {
                        // Report row 1, column 1.
                        transport.write_input(id, "\u{1b}[1;1R").expect("cpr reply");
                        return;
                    }
                }
            }
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_spawned_process_produces_real_output_through_the_pty() {
    let mut transport = PtyTransport::new(echo_binary());
    let id = ident("e-output");

    let (pid, token) = transport.spawn(&id, None).expect("spawn should succeed");
    assert!(pid > 0, "a live process must report a real pid");
    assert!(token > 0);

    answer_cursor_query(&mut transport, &id);

    let line = if cfg!(windows) {
        "echo nous-pty-probe\r\n"
    } else {
        "echo nous-pty-probe\n"
    };
    transport
        .write_input(&id, line)
        .expect("write should reach the pty");

    let seen = wait_for_output(&transport, &id, "nous-pty-probe", Duration::from_secs(15));
    assert!(
        seen.contains("nous-pty-probe"),
        "expected the echoed marker in pty output, got: {seen:?}"
    );

    transport
        .request_close(&id)
        .expect("close should be delivered");
    transport.dispose(&id);
    assert_eq!(transport.owned_count(), 0);
}

#[test]
fn input_is_written_verbatim_without_an_implicit_newline() {
    // A host that appended a newline could submit on the user's behalf, and an
    // added newline is exactly what would answer a permission prompt. Write
    // without a terminator: the shell echoes the keystrokes but must not run
    // them, so the marker appears once rather than twice.
    let mut transport = PtyTransport::new(echo_binary());
    let id = ident("e-verbatim");
    transport.spawn(&id, None).expect("spawn");
    answer_cursor_query(&mut transport, &id);

    transport
        .write_input(&id, "echo unterminated-marker")
        .expect("write");

    let seen = wait_for_output(
        &transport,
        &id,
        "unterminated-marker",
        Duration::from_secs(10),
    );
    assert!(
        seen.contains("unterminated-marker"),
        "the typed text should echo back, got: {seen:?}"
    );

    // Give the shell time to run it, if it were going to.
    std::thread::sleep(Duration::from_millis(500));
    let mut total = seen;
    if let Some(signals) = transport.drain_signals(&id) {
        for signal in signals {
            if let PtySignal::Output(bytes) = signal {
                total.push_str(&String::from_utf8_lossy(&bytes));
            }
        }
    }
    let occurrences = total.matches("unterminated-marker").count();
    assert_eq!(
        occurrences, 1,
        "input must not be submitted for the user; saw {occurrences} occurrences in {total:?}"
    );

    transport.request_close(&id).ok();
    transport.dispose(&id);
}

#[test]
fn a_closed_process_is_observed_as_exited() {
    let mut transport = PtyTransport::new(echo_binary());
    let id = ident("e-exit");
    transport.spawn(&id, None).expect("spawn");

    transport
        .request_close(&id)
        .expect("close should be delivered");

    // Exit is *observed*, not assumed. Poll until the wait reports it.
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut exited = false;
    while Instant::now() < deadline {
        if transport.try_exit_status(&id) == Some(true) {
            exited = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(exited, "the process should have been reaped after close");

    transport.dispose(&id);
}

#[test]
fn resize_is_accepted_by_a_live_pty() {
    let mut transport = PtyTransport::new(echo_binary());
    let id = ident("e-resize");
    transport.spawn(&id, None).expect("spawn");

    assert_eq!(transport.resize(&id, 120, 40), Ok(()));
    assert_eq!(transport.resize(&id, 80, 24), Ok(()));

    transport.request_close(&id).ok();
    transport.dispose(&id);
}

#[test]
fn two_processes_are_owned_independently() {
    let mut transport = PtyTransport::new(echo_binary());
    let a = ident("e-a");
    let b = ident("e-b");

    let (pid_a, token_a) = transport.spawn(&a, None).expect("spawn a");
    let (pid_b, token_b) = transport.spawn(&b, None).expect("spawn b");

    assert_ne!(pid_a, pid_b, "two live processes must have distinct pids");
    assert_ne!(token_a, token_b);
    assert_eq!(transport.owned_count(), 2);

    // Disposing one must not disturb the other.
    transport.request_close(&a).ok();
    transport.dispose(&a);
    assert_eq!(transport.owned_count(), 1);
    assert_eq!(transport.resize(&b, 100, 30), Ok(()));
    assert_eq!(transport.write_input(&a, "x"), Err(Refusal::NotOwned));

    transport.request_close(&b).ok();
    transport.dispose(&b);
}

#[test]
fn a_disposed_process_no_longer_accepts_operations() {
    let mut transport = PtyTransport::new(echo_binary());
    let id = ident("e-disposed");
    transport.spawn(&id, None).expect("spawn");
    transport.request_close(&id).ok();
    transport.dispose(&id);

    assert_eq!(transport.write_input(&id, "hi"), Err(Refusal::NotOwned));
    assert_eq!(transport.request_interrupt(&id), Err(Refusal::NotOwned));
    assert!(transport.drain_signals(&id).is_none());
}
