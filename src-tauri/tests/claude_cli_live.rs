//! The real coding CLI through the real adapter.
//!
//! Everything before this proved the transport against a trivial system
//! binary. This proves discovery, spawn, output, and close work against the
//! actual CLI this host exists to own.
//!
//! Note what it does *not* claim. The CLI starting and emitting bytes is not
//! evidence that a model read anything, that a turn ran, or that K5 context was
//! delivered. Those need the trusted TypeScript admission bridge and the
//! interactive acceptance in the contract's section 8, which is separate,
//! explicitly authorised work. This test proves the layer underneath is real.
//!
//! Skipped, not failed, where no CLI is installed.

use nous_local_host::contract::HostControlIdentity;
use nous_local_host::discovery::{resolve_from_path, DiscoveryError};
use nous_local_host::host::ProcessTransport;
use nous_local_host::pty::{PtySignal, PtyTransport};
use std::path::Path;
use std::time::{Duration, Instant};

fn ident() -> HostControlIdentity {
    HostControlIdentity {
        project_id: "nous".into(),
        session_id: "claude-cli-live".into(),
        execution_id: "e1".into(),
    }
}

fn resolved_cli() -> Option<std::path::PathBuf> {
    let path_var = std::env::var("PATH").unwrap_or_default();
    let exists = |p: &Path| p.exists();
    match resolve_from_path(&path_var, &exists) {
        Ok(binary) => Some(binary),
        Err(DiscoveryError::NotOnPath) => {
            eprintln!("skipped: no coding CLI on PATH");
            None
        }
        Err(DiscoveryError::ShimWithoutBinary) => {
            eprintln!("skipped: a shim is on PATH but its package binary is missing");
            None
        }
    }
}

#[test]
fn the_real_cli_launches_and_streams_through_the_adapter() {
    let Some(binary) = resolved_cli() else { return };

    let mut transport = PtyTransport::new(binary.clone());
    let id = ident();

    // A fresh launch carries no arguments — the renderer cannot choose argv,
    // so this is the same code path a real start takes.
    let (pid, token) = transport.spawn(&id, None).expect("the real CLI should spawn");
    assert!(pid > 0, "a live CLI process must report a real pid");
    assert!(token > 0);

    // The CLI opens by asking the terminal where the cursor is (`ESC [ 6 n`)
    // and draws nothing until that is answered. A renderer must reply, or the
    // user sees a permanently blank pane. Reply here so the CLI proceeds.
    //
    // The transport cannot do this itself, by design: answering means parsing
    // escape sequences, and the contract keeps terminal emulation out of the
    // host. Answering belongs to whatever renders the terminal.
    let mut answered = false;
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut output = String::new();
    while Instant::now() < deadline {
        if let Some(signals) = transport.drain_signals(&id) {
            for signal in signals {
                if let PtySignal::Output(bytes) = signal {
                    output.push_str(&String::from_utf8_lossy(&bytes));
                }
            }
        }
        if !answered && output.contains("\u{1b}[6n") {
            transport
                .write_input(&id, "\u{1b}[1;1R")
                .expect("cursor-position reply should reach the pty");
            answered = true;
        }
        if answered && !output.replace("\u{1b}[6n", "").trim().is_empty() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(
        answered,
        "expected the CLI to request a cursor-position report on startup"
    );

    assert!(
        !output.trim().is_empty(),
        "expected output from the real CLI at {}, got nothing",
        binary.display()
    );

    // ConPTY itself emits a cursor-position query (`ESC [ 6 n`) as the terminal
    // comes up, before the child has written anything. Accepting that as
    // "the CLI produced output" would make this test pass against any binary
    // at all, including one that starts and immediately hangs. Require at
    // least one byte that is not part of that handshake.
    let beyond_handshake: String = output.replace("\u{1b}[6n", "");
    assert!(
        !beyond_handshake.trim().is_empty(),
        "only the ConPTY cursor-position handshake arrived ({} bytes); \
         the CLI itself produced nothing: {output:?}",
        output.len()
    );

    // Close and confirm the exit is *observed*, not assumed. A host that
    // reported exit on request would be claiming a fact it had not seen.
    transport
        .request_close(&id)
        .expect("close should be delivered");
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut exited = false;
    while Instant::now() < deadline {
        if transport.try_exit_status(&id) == Some(true) {
            exited = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    transport.dispose(&id);

    assert!(exited, "the real CLI should be reaped after close");
    assert_eq!(
        transport.owned_count(),
        0,
        "disposal must release the mapping"
    );

    eprintln!("resolved binary: {}", binary.display());
    eprintln!("observed {} bytes of startup output", output.len());
}

#[test]
fn closing_the_real_cli_leaves_no_owned_process_behind() {
    // Orphan containment: after close and dispose the host must hold nothing,
    // so a restart cannot inherit a half-owned mapping.
    let Some(binary) = resolved_cli() else { return };

    let mut transport = PtyTransport::new(binary);
    let id = ident();
    transport.spawn(&id, None).expect("spawn");
    assert_eq!(transport.owned_count(), 1);

    transport.request_close(&id).ok();
    transport.dispose(&id);

    assert_eq!(transport.owned_count(), 0);
    assert!(transport.drain_signals(&id).is_none());
}
