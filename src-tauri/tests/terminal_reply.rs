//! Terminal protocol replies are not user input and never declare readiness.
use nous_local_host::contract::{
    HostControlIdentity, Operation, OperationBody, Refusal, Request, Status, CONTRACT_VERSION,
};
use nous_local_host::host::{AdmissionAuthority, Host, ProcessTransport};
use nous_local_host::ipc::CallerContext;
use nous_local_host::state::TransportState;
use nous_local_host::terminal_reply::{
    dispatch_terminal_reply, TerminalReplyRequest, TERMINAL_REPLY_VERSION,
};
use uuid::Uuid;

#[derive(Default)]
struct Transport {
    writes: Vec<String>,
    fail: bool,
}
impl ProcessTransport for Transport {
    fn spawn(
        &mut self,
        _: &HostControlIdentity,
        _: Option<&std::path::Path>,
    ) -> Result<(u32, u64), Refusal> {
        Ok((123, 1))
    }
    fn write_input(&mut self, _: &HostControlIdentity, text: &str) -> Result<(), Refusal> {
        self.writes.push(text.into());
        if self.fail {
            Err(Refusal::TransportFailed)
        } else {
            Ok(())
        }
    }
    fn request_interrupt(&mut self, _: &HostControlIdentity) -> Result<(), Refusal> {
        Ok(())
    }
    fn resize(&mut self, _: &HostControlIdentity, _: u32, _: u32) -> Result<(), Refusal> {
        Ok(())
    }
    fn request_close(&mut self, _: &HostControlIdentity) -> Result<(), Refusal> {
        Ok(())
    }
}
struct Admits;
impl AdmissionAuthority for Admits {
    fn resolve_start(
        &mut self,
        _: &HostControlIdentity,
    ) -> Result<Option<std::path::PathBuf>, Refusal> {
        // Admits without naming a directory: this suite is about terminal
        // replies, not about where the child runs.
        Ok(None)
    }
    fn resolve_resume(&mut self, _: &HostControlIdentity) -> Result<String, Refusal> {
        Err(Refusal::ResumeUnavailable)
    }
}
fn setup() -> (Host, Transport, TerminalReplyRequest) {
    let mut host = Host::new(Uuid::new_v4());
    host.authorize_window();
    let identity = HostControlIdentity {
        project_id: "nous".into(),
        session_id: "s1".into(),
        execution_id: "e1".into(),
    };
    let start = Request {
        contract_version: CONTRACT_VERSION.into(),
        host_epoch: host.epoch(),
        request_id: Uuid::new_v4(),
        identity: identity.clone(),
        operation: Operation::Start,
        body: OperationBody::Empty {},
    };
    let mut transport = Transport::default();
    assert_eq!(
        host.handle(&start, &mut Admits, &mut transport).status,
        Status::Accepted
    );
    let process = host.registry_mut().get_mut(&identity).unwrap();
    let incarnation = process.incarnation;
    let sequence = process.next_sequence();
    let request = TerminalReplyRequest {
        contract_version: TERMINAL_REPLY_VERSION.into(),
        host_epoch: host.epoch(),
        identity,
        incarnation,
        sequence,
        cursor_position_replies: 1,
    };
    (host, transport, request)
}
fn operator() -> CallerContext<'static> {
    CallerContext {
        window_label: "operator",
    }
}

#[test]
fn starting_process_accepts_terminal_reply_but_still_refuses_user_input() {
    let (mut host, mut transport, reply) = setup();
    assert_eq!(
        dispatch_terminal_reply(&operator(), &mut host, &reply, &mut transport),
        Ok(())
    );
    assert_eq!(transport.writes, ["\x1b[1;1R"]);
    assert_eq!(
        host.registry().state_of(&reply.identity),
        Some(TransportState::Starting)
    );
    let input = Request {
        contract_version: CONTRACT_VERSION.into(),
        host_epoch: host.epoch(),
        request_id: Uuid::new_v4(),
        identity: reply.identity.clone(),
        operation: Operation::Input,
        body: OperationBody::Input {
            text: "not ready".into(),
        },
    };
    assert_eq!(
        host.handle(&input, &mut Admits, &mut transport).reason,
        Some(Refusal::NotRunning)
    );
    assert_eq!(transport.writes.len(), 1);
}

#[test]
fn replies_require_window_epoch_identity_incarnation_and_emitted_sequence() {
    for case in 0..6 {
        let (mut host, mut transport, mut reply) = setup();
        let mut caller = operator();
        let expected = match case {
            0 => {
                caller.window_label = "remote";
                Refusal::UnauthorizedWindow
            }
            1 => {
                reply.host_epoch = Uuid::new_v4();
                Refusal::StaleHost
            }
            2 => {
                reply.identity.execution_id = "foreign".into();
                Refusal::NotOwned
            }
            3 => {
                reply.incarnation = Uuid::new_v4();
                Refusal::NotOwned
            }
            4 => {
                reply.sequence = 1;
                Refusal::InvalidRequest
            }
            _ => {
                reply.contract_version = "future".into();
                Refusal::UnsupportedVersion
            }
        };
        assert_eq!(
            dispatch_terminal_reply(&caller, &mut host, &reply, &mut transport),
            Err(expected)
        );
        assert!(transport.writes.is_empty());
    }
}

#[test]
fn duplicate_or_older_frames_never_repeat_writes_even_after_write_error() {
    for fail in [false, true] {
        let (mut host, mut transport, reply) = setup();
        transport.fail = fail;
        let first = dispatch_terminal_reply(&operator(), &mut host, &reply, &mut transport);
        assert_eq!(
            first,
            if fail {
                Err(Refusal::TransportFailed)
            } else {
                Ok(())
            }
        );
        let second = dispatch_terminal_reply(&operator(), &mut host, &reply, &mut transport);
        assert_eq!(second, first);
        assert_eq!(transport.writes.len(), 1);
    }
}

#[test]
fn closing_exited_failed_or_broken_transport_never_accepts_replies() {
    for state in [
        TransportState::Closing,
        TransportState::Exited,
        TransportState::Failed,
        TransportState::Starting,
    ] {
        let (mut host, mut transport, reply) = setup();
        let process = host.registry_mut().get_mut(&reply.identity).unwrap();
        process.state = state;
        process.transport_failed = state == TransportState::Starting;
        assert!(dispatch_terminal_reply(&operator(), &mut host, &reply, &mut transport).is_err());
        assert!(transport.writes.is_empty());
    }
}

#[test]
fn output_carrying_query_bytes_cannot_write_without_a_lifetime_ceiling() {
    // Ordinary CLI output can contain query bytes across many frames. The
    // per-frame cap alone would let frame count become unbounded stdin writes.
    let (mut host, mut transport, mut reply) = setup();
    let mut written = 0u32;
    for sequence in 0..200u64 {
        host.registry_mut()
            .get_mut(&reply.identity)
            .unwrap()
            .next_sequence();
        reply.sequence = sequence;
        reply.cursor_position_replies = 8;
        if dispatch_terminal_reply(&operator(), &mut host, &reply, &mut transport).is_ok() {
            written += 8;
        }
    }
    assert!(written > 0, "a genuine handshake is still answered");
    assert!(
        written <= 64,
        "lifetime writes stayed bounded, got {written}"
    );
    assert_eq!(transport.writes.len() as u32, written / 8);
}

#[cfg(windows)]
#[test]
fn real_starting_conpty_accepts_reply_without_marking_ready() {
    use nous_local_host::pty::PtyTransport;
    use nous_local_host::{Emission, Supervisor};
    use std::time::{Duration, Instant};
    let mut host = Host::new(Uuid::new_v4());
    host.authorize_window();
    let identity = HostControlIdentity {
        project_id: "nous".into(),
        session_id: "terminal-proof".into(),
        execution_id: "e1".into(),
    };
    let cmd = std::path::PathBuf::from(std::env::var_os("SystemRoot").expect("Windows root"))
        .join("System32/cmd.exe");
    let mut transport = PtyTransport::new(cmd);
    let request = Request {
        contract_version: CONTRACT_VERSION.into(),
        host_epoch: host.epoch(),
        request_id: Uuid::new_v4(),
        identity: identity.clone(),
        operation: Operation::Start,
        body: OperationBody::Empty {},
    };
    let start = host.handle(&request, &mut Admits, &mut transport);
    let mut supervisor = Supervisor::new();
    let mut query = String::new();
    let mut replied = false;
    let mut output_after_reply = false;
    let deadline = Instant::now() + Duration::from_secs(10);
    while start.status == Status::Accepted && Instant::now() < deadline {
        for emission in supervisor.poll(&mut host, &mut transport, Instant::now()) {
            if let Emission::Output(frame) = emission {
                if replied {
                    output_after_reply |= !frame.text.trim().is_empty();
                }
                query.push_str(&frame.text);
                if !replied && query.contains("\x1b[6n") {
                    let reply = TerminalReplyRequest {
                        contract_version: TERMINAL_REPLY_VERSION.into(),
                        host_epoch: host.epoch(),
                        identity: identity.clone(),
                        incarnation: frame.incarnation,
                        sequence: frame.sequence,
                        cursor_position_replies: 1,
                    };
                    replied =
                        dispatch_terminal_reply(&operator(), &mut host, &reply, &mut transport)
                            .is_ok();
                }
                // Only a query-sized tail is required; no terminal log retained.
                query = query
                    .chars()
                    .rev()
                    .take(3)
                    .collect::<String>()
                    .chars()
                    .rev()
                    .collect();
            }
        }
        if output_after_reply {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let still_starting = host.registry().state_of(&identity) == Some(TransportState::Starting);
    let unreaped = transport.shutdown(Duration::from_secs(10));
    assert!(unreaped.is_empty(), "owned ConPTY child cleanup");
    assert_eq!(start.status, Status::Accepted);
    assert!(
        replied,
        "real ConPTY query received a reply through the owned boundary"
    );
    assert!(
        output_after_reply,
        "system child emitted output after its query was answered"
    );
    assert!(still_starting, "terminal reply does not invent readiness");
}

#[test]
fn older_frames_and_changed_retries_refuse_without_more_writes() {
    let (mut host, mut transport, mut reply) = setup();
    host.registry_mut()
        .get_mut(&reply.identity)
        .unwrap()
        .next_sequence();
    reply.sequence = 1;
    assert_eq!(
        dispatch_terminal_reply(&operator(), &mut host, &reply, &mut transport),
        Ok(())
    );
    reply.cursor_position_replies = 2;
    assert_eq!(
        dispatch_terminal_reply(&operator(), &mut host, &reply, &mut transport),
        Err(Refusal::RequestConflict)
    );
    reply.sequence = 0;
    assert_eq!(
        dispatch_terminal_reply(&operator(), &mut host, &reply, &mut transport),
        Err(Refusal::RequestConflict)
    );
    assert_eq!(transport.writes.len(), 1);
}

#[test]
fn reply_count_is_bounded_and_arbitrary_text_is_not_a_wire_field() {
    for count in [0, 9, u8::MAX] {
        let (mut host, mut transport, mut reply) = setup();
        reply.cursor_position_replies = count;
        assert_eq!(
            dispatch_terminal_reply(&operator(), &mut host, &reply, &mut transport),
            Err(Refusal::InvalidInput)
        );
        assert!(transport.writes.is_empty());
    }
    let (mut host, mut transport, mut reply) = setup();
    reply.cursor_position_replies = 8;
    assert_eq!(
        dispatch_terminal_reply(&operator(), &mut host, &reply, &mut transport),
        Ok(())
    );
    assert_eq!(transport.writes, ["\x1b[1;1R".repeat(8)]);
    let mut json = serde_json::to_value(&reply).unwrap();
    json["text"] = serde_json::json!("arbitrary input");
    assert!(serde_json::from_value::<TerminalReplyRequest>(json).is_err());
}
