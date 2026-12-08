//! Admission resolved over the trusted local TypeScript boundary.
//!
//! Rust never mints admission. This module is a *client*: it asks the local
//! lifecycle service whether an identity was admitted, and translates the
//! answer into the contract's closed refusals. Every failure mode Ã¢â‚¬â€
//! unreachable, non-2xx, malformed, oversized Ã¢â‚¬â€ resolves to a refusal. There
//! is no path from a broken bridge to a launched process.
//!
//! # Why hand-written HTTP
//!
//! The request is one fixed POST to loopback with a small JSON body, and the
//! answer is one small JSON object. A client crate would add a dependency tree
//! (and a lockfile invalidation) to express less than this file does. If this
//! ever needs TLS, redirects, chunked encoding, or connection reuse, it should
//! become a crate rather than grow here.
//!
//! # What crosses the boundary
//!
//! Out: canonical identity fields and the contract version. In: a status token
//! and, for resume, an opaque native session reference. No prompts, no output,
//! no credentials, no task content. Response bodies are never logged Ã¢â‚¬â€ a parse
//! failure reports *that* it failed, never what it read.

use crate::contract::{Refusal, CONTRACT_VERSION};
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::time::{Duration, Instant};

/// Cap on a response we will read. The contract's answers are small; anything
/// larger is a misconfigured endpoint, not a bigger truth.
const MAX_RESPONSE_BYTES: usize = 64 * 1024;

/// Cap on a `start-context` pickup response (`context_task/v1` ceiling is
/// 256 KiB plus bounded JSON envelope metadata).
const START_CONTEXT_MAX_RESPONSE_BYTES: usize = 320 * 1024;

/// Bound on a single blocking socket operation.
///
/// This alone is NOT a bound on the exchange: a responder that trickles one
/// byte every four seconds resets it on every read. [`TOTAL_DEADLINE`] is the
/// real ceiling; this only keeps an individual syscall from blocking forever.
const STEP_DEADLINE: Duration = Duration::from_secs(5);

/// Wall-clock ceiling on the whole exchange, connect through last byte.
///
/// Without this a slow-drip responder holds the calling thread indefinitely.
/// Once this bridge is bound into the host that thread is the one answering
/// IPC, so an unbounded read would stall the user's own interrupt and close.
const TOTAL_DEADLINE: Duration = Duration::from_secs(10);

/// Wall-clock ceiling for ACP first-prompt `start-context` pickup so a stalled
/// or slow endpoint never freezes user prompt submission (`<= 2s`).
pub const START_CONTEXT_DEADLINE: Duration = Duration::from_secs(2);


/// Where the trusted resolver listens, and the token that authorizes this host.
///
/// The address is checked as loopback at construction: a bridge that could be
/// pointed at a remote host would turn admission into a network trust decision.
///
/// Loopback is a containment boundary, not authentication of the responder.
/// Whatever holds the port receives this token on the first request. Which
/// process is entitled to hold it is the open endpoint-bootstrap decision.
#[derive(Clone)]
pub struct BridgeEndpoint {
    address: SocketAddr,
    token: String,
}

/// Hand-written so the token cannot reach a log, a panic message, or an
/// `unwrap` on a `Result` carrying this type. A derived `Debug` would print it.
impl std::fmt::Debug for BridgeEndpoint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BridgeEndpoint")
            .field("address", &self.address)
            .field("token", &"<redacted>")
            .finish()
    }
}

impl BridgeEndpoint {
    /// Build an endpoint, refusing anything that is not loopback.
    ///
    /// An absent token is refused here rather than at call time: a bridge that
    /// cannot authenticate has no honest behaviour except to not exist.
    pub fn new(address: SocketAddr, token: impl Into<String>) -> Result<Self, EndpointError> {
        if !is_loopback(address.ip()) {
            return Err(EndpointError::NotLoopback);
        }
        let token = token.into();
        if token.trim().is_empty() {
            return Err(EndpointError::MissingToken);
        }
        // The token becomes a header value. Control characters would let a
        // crafted token inject headers of its own.
        if token.bytes().any(|b| b < 0x20 || b == 0x7f) {
            return Err(EndpointError::MalformedToken);
        }
        Ok(Self { address, token })
    }

    pub fn address(&self) -> SocketAddr {
        self.address
    }
}

/// Whether a chunked response has delivered its terminating chunk.
///
/// `false` until a full head has arrived and that head declares chunked
/// encoding, so a length-delimited response is never judged by this rule.
fn chunked_complete(raw: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(raw) else {
        return false;
    };
    let Some((head, body)) = text.split_once("\r\n\r\n") else {
        return false;
    };
    is_chunked(head) && decode_chunked(body).is_some()
}

/// Whether a response head declares chunked transfer encoding.
fn is_chunked(head: &str) -> bool {
    head.lines().any(|line| {
        line.split_once(':').is_some_and(|(name, value)| {
            name.eq_ignore_ascii_case("transfer-encoding")
                && value
                    .to_ascii_lowercase()
                    .split(',')
                    .any(|v| v.trim() == "chunked")
        })
    })
}

/// Join a chunked body into the bytes it encodes.
///
/// `None` for any malformed framing â€” a body we cannot decode is not a body we
/// may hand on as if it were whole. Deliberately minimal: sizes are hex,
/// chunk extensions after `;` are ignored, and a missing terminating `0` chunk
/// is a failure rather than a truncated success.
fn decode_chunked(body: &str) -> Option<String> {
    let mut rest = body;
    let mut decoded = String::new();
    loop {
        let (header, tail) = rest.split_once("\r\n")?;
        let size_text = header.split(';').next()?.trim();
        let size = usize::from_str_radix(size_text, 16).ok()?;
        if size == 0 {
            return Some(decoded);
        }
        if tail.len() < size {
            return None;
        }
        // Chunk sizes count bytes; slicing on a non-boundary would panic, so
        // the split is checked rather than indexed blindly.
        let (chunk, after) = tail.split_at_checked(size)?;
        decoded.push_str(chunk);
        rest = after.strip_prefix("\r\n")?;
    }
}

/// Whether a session token is safe to place in a header value.
///
/// The load-bearing part is rejecting CR and LF: this value is interpolated
/// into the request head, so an unvalidated token could inject headers of its
/// own. The 160-byte ceiling matches the canonical bound the service enforces.
fn is_usable_session(session: &str) -> bool {
    !session.is_empty()
        && session.len() <= 160
        && session
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
}

fn is_valid_execution_query_id(execution_id: &str) -> bool {
    !execution_id.is_empty()
        && execution_id.len() <= 160
        && execution_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.~".contains(&b))
}

fn is_loopback(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => v6.is_loopback(),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EndpointError {
    NotLoopback,
    MissingToken,
    MalformedToken,
}

/// Resolves admission by asking the local lifecycle service.
pub struct HttpAdmissionAuthority {
    endpoint: BridgeEndpoint,
}

impl HttpAdmissionAuthority {
    pub fn new(endpoint: BridgeEndpoint) -> Self {
        Self { endpoint }
    }

    /// Read one bounded allow-listed path on behalf of the operator window.
    ///
    /// The packaged webview has no API token â€” only this host holds the local
    /// handoff credential â€” so without this the desktop cannot read the
    /// lifecycle data its own UI renders. The path allow-list is enforced here
    /// AND at the service; neither side relies on the other.
    ///
    /// Returns the HTTP status and body so the renderer can distinguish "the
    /// service said no" from "the service could not be reached". The body is
    /// never logged and never inspected here.
    pub fn read(&self, path: &str, session: &str) -> Result<(u16, String), Refusal> {
        if !crate::api_read::is_desktop_read_path(path) {
            return Err(Refusal::UnsupportedOperation);
        }
        if !is_usable_session(session) {
            return Err(Refusal::IdentityMismatch);
        }
        let raw = self.exchange("GET", path, "", session)?;
        Self::api_reply(&raw)
    }

    /// Collect the admitted schemaVersion `"2"` K5 start-context intent for an
    /// ACP execution within [`START_CONTEXT_DEADLINE`] (`<= 2s`). Refuses fail-closed
    /// on missing context, V1-only envelopes, identity mismatch, or outage.
    pub fn read_start_context(
        &self,
        execution_id: &str,
        session: &str,
    ) -> Result<serde_json::Value, Refusal> {
        self.read_start_context_with_timeout(execution_id, session, START_CONTEXT_DEADLINE)
    }

    /// Read the bounded project-scoped ratified/superseded decision snapshot
    /// (`GET /api/lifecycle/decisions`) within [`START_CONTEXT_DEADLINE`].
    /// Fails closed on any non-2xx status, outage, timeout, malformed payload,
    /// or non-`"ready"` state so stale/unverified decisions are never served.
    pub fn read_lifecycle_decisions_with_timeout(
        &self,
        session: &str,
        timeout: Duration,
    ) -> Result<serde_json::Value, Refusal> {
        if !is_usable_session(session) {
            return Err(Refusal::IdentityMismatch);
        }
        let bounded = timeout.min(START_CONTEXT_DEADLINE);
        let step = bounded.min(STEP_DEADLINE);
        let total = bounded.min(TOTAL_DEADLINE);
        let raw = self.exchange_with_bounds(
            "GET",
            "/api/lifecycle/decisions",
            "",
            session,
            step,
            total,
            MAX_RESPONSE_BYTES,
        )?;
        let (status, body) = Self::api_reply(&raw)?;
        if !(200..300).contains(&status) {
            return Err(refusal_for_status(status));
        }
        let parsed: serde_json::Value =
            serde_json::from_str(body.trim()).map_err(|_| Refusal::AuthorityUnavailable)?;
        let object = parsed.as_object().ok_or(Refusal::AuthorityUnavailable)?;
        if object.get("state").and_then(|v| v.as_str()) != Some("ready") {
            return Err(Refusal::AuthorityUnavailable);
        }
        Ok(parsed)
    }

    /// Bounded [`HttpAdmissionAuthority::read_start_context`] variant parameterized
    /// by timeout (clamped never to exceed [`START_CONTEXT_DEADLINE`] / [`STEP_DEADLINE`]).
    pub fn read_start_context_with_timeout(
        &self,
        execution_id: &str,
        session: &str,
        timeout: Duration,
    ) -> Result<serde_json::Value, Refusal> {
        if !is_valid_execution_query_id(execution_id) || !is_usable_session(session) {
            return Err(Refusal::IdentityMismatch);
        }
        let bounded = timeout.min(START_CONTEXT_DEADLINE);
        let step = bounded.min(STEP_DEADLINE);
        let total = bounded.min(TOTAL_DEADLINE);
        let path = format!("/api/host-control/start-context?executionId={execution_id}");
        let raw = self.exchange_with_bounds(
            "GET",
            &path,
            "",
            session,
            step,
            total,
            START_CONTEXT_MAX_RESPONSE_BYTES,
        )?;
        let (status, body) = Self::api_reply(&raw)?;
        if !(200..300).contains(&status) {
            return Err(refusal_for_status(status));
        }
        let parsed: serde_json::Value =
            serde_json::from_str(body.trim()).map_err(|_| Refusal::AuthorityUnavailable)?;
        let object = parsed.as_object().ok_or(Refusal::AuthorityUnavailable)?;
        match object.get("contractVersion").and_then(|v| v.as_str()) {
            Some(version) if version == CONTRACT_VERSION => {}
            _ => return Err(Refusal::AuthorityUnavailable),
        }
        match object.get("status").and_then(|v| v.as_str()) {
            Some("admitted") => {
                let intent = object.get("intent").ok_or(Refusal::ContextIncomplete)?;
                let intent_obj = intent.as_object().ok_or(Refusal::ContextIncomplete)?;
                if intent_obj.get("schemaVersion").and_then(|v| v.as_str()) != Some("2") {
                    return Err(Refusal::ContextIncomplete);
                }
                if intent_obj.get("executionId").and_then(|v| v.as_str()) != Some(execution_id) {
                    return Err(Refusal::IdentityMismatch);
                }
                if !intent_obj.get("taskContext").is_some_and(|v| v.is_object()) {
                    return Err(Refusal::ContextIncomplete);
                }
                Ok(intent.clone())
            }
            Some("refused") => Err(object
                .get("reason")
                .and_then(|v| v.as_str())
                .and_then(refusal_for_reason)
                .unwrap_or(Refusal::NotAdmitted)),
            _ => Err(Refusal::AuthorityUnavailable),
        }
    }

    /// A fixed native bootstrap, never a renderer-selected write path or body.
    pub fn bootstrap_session(&self, session: &str) -> Result<(u16, String), Refusal> {
        if !session.is_empty() && !is_usable_session(session) {
            return Err(Refusal::IdentityMismatch);
        }
        let raw = self.exchange("POST", "/api/host-control/session/bootstrap", "{}", session)?;
        Self::api_reply(&raw)
    }

    /// Create one interactive desktop execution through lifecycle authority.
    ///
    /// Like bootstrap, this is one exact POST with an empty body. The caller can
    /// name no project/run/task/execution and no arbitrary path; the service
    /// resolves scope from the durable session header and returns the identity
    /// it registered.
    pub fn start_session(&self, session: &str) -> Result<(u16, String), Refusal> {
        if !is_usable_session(session) {
            return Err(Refusal::IdentityMismatch);
        }
        // These are HOST facts, so the host — not Nous and never the renderer —
        // produces them. Distinct UUID-backed namespaces satisfy the dispatch
        // contract's explicit non-aliasing rules. The two digest fields are
        // opaque host attestations: Nous validates their shape and exact-equality
        // fences them; it does not recompute or interpret them.
        let id = uuid::Uuid::new_v4().simple().to_string();
        let capsule_digest = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let dependency_digest = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let body = serde_json::json!({
            "receipt": {
                "schemaVersion": "2",
                // One plan identity per native session. The service validates
                // the `nous.desktop.session.` namespace and keeps the plan shape
                // fixed. Reusing one global plan would supersede every prior
                // interactive execution on each New Session and make honest
                // history/resume impossible.
                "planId": format!("nous.desktop.session.{id}"),
                "planVersion": "1",
                "runId": format!("desktop.run.{id}"),
                "tasks": [{
                    "taskId": format!("desktop.task.{id}"),
                    "hostAgentId": format!("desktop.agent.{id}"),
                    "executionId": format!("desktop.exec.{id}"),
                    "capsuleId": format!("desktop.capsule.{id}"),
                    "capsuleDigest": capsule_digest,
                    "capsuleGeneration": 1,
                    "dependencyDigest": dependency_digest
                }]
            }
        })
        .to_string();
        let raw = self.exchange(
            "POST",
            "/api/host-control/session/start",
            &body,
            session,
        )?;
        Self::api_reply(&raw)
    }

    /// Record one bounded ACP observation. The path is fixed; the body is the
    /// closed activity object the TypeScript mapper accepts. Nothing here is a
    /// general write proxy.
    pub fn post_acp_activity(&self, session: &str, body: &str) -> Result<(u16, String), Refusal> {
        if !is_usable_session(session) || body.len() > 8_192 {
            return Err(Refusal::InvalidInput);
        }
        let raw = self.exchange("POST", "/api/host-control/acp-activity", body, session)?;
        Self::api_reply(&raw)
    }

    fn api_reply(raw: &[u8]) -> Result<(u16, String), Refusal> {
        let text = std::str::from_utf8(raw).map_err(|_| Refusal::AuthorityUnavailable)?;
        let (head, body) = text
            .split_once("\r\n\r\n")
            .ok_or(Refusal::AuthorityUnavailable)?;
        let status: u16 = head
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1).map(str::to_owned))
            .ok_or(Refusal::AuthorityUnavailable)?
            .parse()
            .map_err(|_| Refusal::AuthorityUnavailable)?;
        // The service answers GET reads chunked, with no `Content-Length`.
        // Returning the framing bytes verbatim would hand the renderer a body
        // that cannot be parsed, so the chunks are joined here.
        if is_chunked(head) {
            return Ok((
                status,
                decode_chunked(body).ok_or(Refusal::AuthorityUnavailable)?,
            ));
        }
        Ok((status, body.to_string()))
    }

    /// One request, one response, one connection. No pooling: a reused socket
    /// would outlive the host epoch it was authorized under.
    fn exchange(
        &self,
        method: &str,
        path: &str,
        body: &str,
        session: &str,
    ) -> Result<Vec<u8>, Refusal> {
        self.exchange_with_bounds(
            method,
            path,
            body,
            session,
            STEP_DEADLINE,
            TOTAL_DEADLINE,
            MAX_RESPONSE_BYTES,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn exchange_with_bounds(
        &self,
        method: &str,
        path: &str,
        body: &str,
        session: &str,
        step_deadline: Duration,
        total_deadline: Duration,
        max_response_bytes: usize,
    ) -> Result<Vec<u8>, Refusal> {
        if step_deadline.is_zero() || total_deadline.is_zero() {
            return Err(Refusal::AuthorityUnavailable);
        }
        let started = Instant::now();
        let mut stream = TcpStream::connect_timeout(&self.endpoint.address, step_deadline)
            .map_err(|_| Refusal::AuthorityUnavailable)?;
        stream
            .set_read_timeout(Some(step_deadline))
            .map_err(|_| Refusal::AuthorityUnavailable)?;
        stream
            .set_write_timeout(Some(step_deadline))
            .map_err(|_| Refusal::AuthorityUnavailable)?;

        let request = format!(
            "{method} {path} HTTP/1.1\r\n\
             Host: {host}\r\n\
             Authorization: Bearer {token}\r\n\
             X-Nous-Session: {session}\r\n\
             Content-Type: application/json\r\n\
             Content-Length: {len}\r\n\
             Connection: close\r\n\
             \r\n\
             {body}",
            host = self.endpoint.address,
            token = self.endpoint.token,
            len = body.len(),
        );
        stream
            .write_all(request.as_bytes())
            .map_err(|_| Refusal::AuthorityUnavailable)?;
        stream.flush().map_err(|_| Refusal::AuthorityUnavailable)?;

        // Bounded in two dimensions, because either one alone can be evaded.
        // The byte cap stops a huge body; the wall-clock cap stops a small body
        // delivered one byte at a time, which would otherwise reset the
        // per-read timeout forever. Read in chunks rather than `read_to_end` so
        // both checks are reached between reads instead of after the whole
        // stream has arrived.
        //
        // Completion is decided by `Content-Length`, not by EOF. We ask for
        // `Connection: close`, but that is a request: HTTP/1.1 defaults to
        // keep-alive and a resolver that holds the socket open would otherwise
        // make a correct answer look like a timeout on every single start.
        // Reading the declared length also means a body cut short after a
        // complete JSON object is refused rather than parsed as whole.
        let mut raw = Vec::new();
        let mut chunk = [0u8; 4096];
        let mut expected: Option<usize> = None;
        loop {
            let remaining = total_deadline.checked_sub(started.elapsed());
            let Some(remaining) = remaining.filter(|r| !r.is_zero()) else {
                return Err(Refusal::AuthorityUnavailable);
            };
            // Shrink the per-read timeout to what is left of the total budget,
            // so a read entered just under the ceiling cannot overshoot it by
            // another full step.
            stream
                .set_read_timeout(Some(remaining.min(step_deadline)))
                .map_err(|_| Refusal::AuthorityUnavailable)?;

            match stream.read(&mut chunk) {
                // EOF here is always a failure. Either the declared body never
                // finished arriving, or no complete head with a length ever
                // did. A complete response returns from the length check
                // below and never reaches this arm.
                Ok(0) => return Err(Refusal::AuthorityUnavailable),
                Ok(read) => {
                    raw.extend_from_slice(&chunk[..read]);
                    // Hitting the cap is a failure, not a truncated body parsed
                    // as though it were complete.
                    if raw.len() > max_response_bytes {
                        return Err(Refusal::AuthorityUnavailable);
                    }
                    if expected.is_none() {
                        expected = declared_total(&raw);
                    }
                    if expected.is_some_and(|total| raw.len() >= total) {
                        return Ok(raw);
                    }
                    // A chunked response declares no length, so completeness is
                    // its terminating zero-size chunk instead. Without this the
                    // read runs to EOF and a working service reports as an
                    // outage.
                    if chunked_complete(&raw) {
                        return Ok(raw);
                    }
                }
                Err(_) => return Err(Refusal::AuthorityUnavailable),
            }
        }
    }
}

/// Total bytes a complete response occupies: head, separator, declared body.
///
/// `None` until a full head has arrived, or if it declares no usable
/// `Content-Length`. A response without one cannot be read to a known end, so
/// it is never treated as complete Ã¢â‚¬â€ the caller ends up refusing rather than
/// guessing where the body stopped.
fn declared_total(raw: &[u8]) -> Option<usize> {
    let text = std::str::from_utf8(raw).ok()?;
    let separator = text.find("\r\n\r\n")?;
    let head_len = separator + 4;
    let length: usize = text[..separator].lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case("content-length")
            .then(|| value.trim().parse::<usize>().ok())?
    })?;
    // A declared length past the read cap is refused by the cap itself once
    // that many bytes arrive; saturating here keeps the arithmetic honest
    // rather than wrapping into a small total that would look complete.
    head_len.checked_add(length)
}

/// Map a transport status onto the contract's vocabulary.
///
/// 404 is `unknown_execution` because that is what the resolver's own route
/// returns for an execution it cannot find. Everything else collapses to
/// `authority_unavailable`: the authority did not answer, which is a different
/// fact from answering "no".
fn refusal_for_status(code: u16) -> Refusal {
    match code {
        404 => Refusal::UnknownExecution,
        403 => Refusal::NotAdmitted,
        _ => Refusal::AuthorityUnavailable,
    }
}

/// The closed set of reasons the resolver may name. Kept explicit rather than
/// derived from `Refusal`: only these answer "was this admitted?", and a
/// resolver must not be able to make this host report a transport-layer
/// refusal such as `stale_host`.
fn refusal_for_reason(reason: &str) -> Option<Refusal> {
    match reason {
        "not_admitted" | "execution_not_admitted" => Some(Refusal::NotAdmitted),
        "unknown_execution" => Some(Refusal::UnknownExecution),
        "identity_mismatch" | "project_mismatch" | "session_mismatch" => {
            Some(Refusal::IdentityMismatch)
        }
        "context_incomplete" => Some(Refusal::ContextIncomplete),
        "context_overflow" => Some(Refusal::ContextOverflow),
        "resume_unavailable" => Some(Refusal::ResumeUnavailable),
        "authority_unavailable" => Some(Refusal::AuthorityUnavailable),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::Refusal;
    use std::io::{Read, Write};
    use std::net::{Ipv4Addr, SocketAddr, TcpListener};
    use std::thread;

    /// A real listener that answers with exactly the bytes given, once.
    ///
    /// Real TCP rather than a trait double: the thing under test is HTTP framing
    /// over a socket, and a double would only prove the double agrees with
    /// itself. The captured request is returned so the outgoing shape can be
    /// asserted too.
    struct Responder {
        address: SocketAddr,
        handle: thread::JoinHandle<String>,
    }

    fn respond_with(raw: &'static str) -> Responder {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind loopback");
        let address = listener.local_addr().expect("local address");
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            // Read only the head plus the declared body; reading to EOF would
            // block until the client closes, which it does not do until it has
            // read the response.
            let mut seen = Vec::new();
            let mut byte = [0u8; 1];
            loop {
                match stream.read(&mut byte) {
                    Ok(0) => break,
                    Ok(_) => {
                        seen.push(byte[0]);
                        let text = String::from_utf8_lossy(&seen);
                        if let Some((head, body)) = text.split_once("\r\n\r\n") {
                            let declared = head
                                .lines()
                                .find_map(|line| {
                                    line.strip_prefix("Content-Length: ")
                                        .and_then(|v| v.trim().parse::<usize>().ok())
                                })
                                .unwrap_or(0);
                            if body.len() >= declared {
                                break;
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
            let _ = stream.write_all(raw.as_bytes());
            let _ = stream.flush();
            String::from_utf8_lossy(&seen).to_string()
        });
        Responder { address, handle }
    }

    fn authority_for(address: SocketAddr) -> HttpAdmissionAuthority {
        HttpAdmissionAuthority::new(
            BridgeEndpoint::new(address, "test-token").expect("loopback endpoint"),
        )
    }

    fn ok_body(body: &str) -> String {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            body.len(),
            body
        )
    }

    #[test]
    fn bootstrap_posts_only_empty_body_and_keeps_session_scope_separate() {
        for session in ["", "cli-bound-session"] {
            let responder = respond_with(Box::leak(
                ok_body(r#"{"projectSlug":"nous","sessionToken":"cli-bound-session"}"#)
                    .into_boxed_str(),
            ));
            let result = authority_for(responder.address).bootstrap_session(session);
            assert!(matches!(result, Ok((200, _))));
            let seen = responder.handle.join().unwrap();
            assert!(seen.starts_with("POST /api/host-control/session/bootstrap HTTP/1.1\r\n"));
            assert!(seen.ends_with("\r\n\r\n{}"));
            assert!(!seen.contains("Origin:"));
            assert!(seen.contains(&format!("X-Nous-Session: {session}\r\n")));
        }
        let authority = authority_for("127.0.0.1:1".parse().unwrap());
        assert_eq!(
            authority.bootstrap_session("bad\r\nheader"),
            Err(Refusal::IdentityMismatch)
        );
        assert_eq!(
            authority.bootstrap_session(&"x".repeat(161)),
            Err(Refusal::IdentityMismatch)
        );
    }

    #[test]
    fn interactive_session_start_posts_one_host_receipt_and_bound_session() {
        let answer = r#"{"status":"started","executionId":"desktop.exec.1","taskId":"desktop.task.1"}"#;
        let responder = respond_with(Box::leak(ok_body(answer).into_boxed_str()));
        let result = authority_for(responder.address).start_session("cli-bound-session");
        assert_eq!(result, Ok((200, answer.to_string())));
        let seen = responder.handle.join().expect("responder thread");
        assert!(seen.starts_with("POST /api/host-control/session/start HTTP/1.1\r\n"));
        assert!(seen.contains("Authorization: Bearer test-token"));
        assert!(seen.contains("X-Nous-Session: cli-bound-session\r\n"));
        let (_, raw_body) = seen.split_once("\r\n\r\n").expect("request body");
        let value: serde_json::Value = serde_json::from_str(raw_body).expect("one JSON body");
        let object = value.as_object().expect("body object");
        assert_eq!(object.len(), 1);
        let receipt = object.get("receipt").and_then(|v| v.as_object()).expect("host receipt");
        assert_eq!(receipt.get("schemaVersion").and_then(|v| v.as_str()), Some("2"));
        assert!(receipt
            .get("planId")
            .and_then(|v| v.as_str())
            .is_some_and(|id| id.starts_with("nous.desktop.session.")));
        let tasks = receipt.get("tasks").and_then(|v| v.as_array()).expect("one task");
        assert_eq!(tasks.len(), 1);
        let task = tasks[0].as_object().expect("task receipt");
        let ids: Vec<_> = ["runId", "taskId", "hostAgentId", "executionId", "capsuleId"]
            .into_iter()
            .map(|key| if key == "runId" { receipt } else { task }.get(key).and_then(|v| v.as_str()).unwrap())
            .collect();
        assert_eq!(ids.iter().collect::<std::collections::HashSet<_>>().len(), ids.len(),
            "run/task/agent/execution/capsule identities must not alias");
        for key in ["capsuleDigest", "dependencyDigest"] {
            let value = task.get(key).and_then(|v| v.as_str()).expect("digest");
            assert_eq!(value.len(), 64);
            assert!(value.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()));
        }
        // Project and durable session are service-owned/header-bound; neither is
        // a host-receipt field the request body may choose.
        assert!(!raw_body.contains("projectId"));
        assert!(!raw_body.contains("sessionId"));

        let authority = authority_for("127.0.0.1:1".parse().unwrap());
        for invalid in ["", "bad\r\nheader"] {
            assert_eq!(authority.start_session(invalid), Err(Refusal::IdentityMismatch));
        }
    }

    #[test]
    fn an_unreachable_resolver_refuses_reads_with_authority_unavailable() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind");
        let address = listener.local_addr().expect("address");
        drop(listener);
        let authority = authority_for(address);
        assert_eq!(
            authority.read("/api/project", "s1"),
            Err(Refusal::AuthorityUnavailable)
        );
    }

    #[test]
    fn a_non_loopback_endpoint_is_refused_at_construction() {
        let remote: SocketAddr = "203.0.113.7:8080".parse().expect("address");
        assert_eq!(
            BridgeEndpoint::new(remote, "token").unwrap_err(),
            EndpointError::NotLoopback
        );
    }

    #[test]
    fn an_absent_or_header_injecting_token_is_refused() {
        let local: SocketAddr = (Ipv4Addr::LOCALHOST, 9).into();
        assert_eq!(
            BridgeEndpoint::new(local, "   ").unwrap_err(),
            EndpointError::MissingToken
        );
        assert_eq!(
            BridgeEndpoint::new(local, "tok\r\nX-Admitted: yes").unwrap_err(),
            EndpointError::MalformedToken
        );
    }

    #[test]
    fn a_connection_dropped_mid_response_is_not_parsed_as_an_answer() {
        let responder = respond_with(
            "HTTP/1.1 200 OK\r\nContent-Length: 120\r\n\r\n{\"activeProject\":\"no",
        );
        let authority = authority_for(responder.address);
        assert_eq!(
            authority.read("/api/project", "s1"),
            Err(Refusal::AuthorityUnavailable)
        );
    }

    #[test]
    fn a_body_truncated_after_a_complete_object_is_still_truncated() {
        let body = r#"{"activeProject":"nous"}"#;
        let raw = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{}",
            body.len() + 500,
            body
        );
        let responder = respond_with(Box::leak(raw.into_boxed_str()));
        let authority = authority_for(responder.address);
        assert_eq!(
            authority.read("/api/project", "s1"),
            Err(Refusal::AuthorityUnavailable)
        );
    }

    #[test]
    fn a_keep_alive_resolver_is_answered_without_waiting_for_a_close() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind loopback");
        let address = listener.local_addr().expect("local address");
        let open = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let hold = open.clone();
        thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            let mut scratch = [0u8; 1024];
            let _ = stream.read(&mut scratch);
            let body = r#"{"activeProject":"nous"}"#;
            let _ = stream.write_all(
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{}",
                    body.len(),
                    body
                )
                .as_bytes(),
            );
            let _ = stream.flush();
            while hold.load(std::sync::atomic::Ordering::Relaxed) {
                thread::sleep(std::time::Duration::from_millis(20));
            }
        });

        let started = std::time::Instant::now();
        let authority = authority_for(address);
        let result = authority.read("/api/project", "s1");
        let elapsed = started.elapsed();
        open.store(false, std::sync::atomic::Ordering::Relaxed);

        assert_eq!(result, Ok((200, r#"{"activeProject":"nous"}"#.into())));
        assert!(
            elapsed < super::STEP_DEADLINE,
            "the answer took {elapsed:?}; it should not have waited on a close"
        );
    }

    #[test]
    fn a_trickling_responder_cannot_hold_the_caller_past_the_total_deadline() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind loopback");
        let address = listener.local_addr().expect("local address");
        let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop = done.clone();
        thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                if stream.write_all(b"x").is_err() {
                    return;
                }
                let _ = stream.flush();
                thread::sleep(std::time::Duration::from_millis(50));
            }
        });

        let started = std::time::Instant::now();
        let authority = authority_for(address);
        let result = authority.read("/api/project", "s1");
        let elapsed = started.elapsed();
        done.store(true, std::sync::atomic::Ordering::Relaxed);

        assert_eq!(result, Err(Refusal::AuthorityUnavailable));
        assert!(
            elapsed >= super::TOTAL_DEADLINE,
            "the exchange returned after {elapsed:?}, so it never rode the ceiling"
        );
        assert!(
            elapsed < super::TOTAL_DEADLINE + std::time::Duration::from_secs(3),
            "the exchange ran for {elapsed:?}, past its wall-clock ceiling"
        );
    }

    #[test]
    fn the_endpoint_never_prints_its_token() {
        // `Result::unwrap` on a type holding this endpoint formats it with
        // Debug. A derived Debug would put the token in a panic message.
        let local: SocketAddr = (Ipv4Addr::LOCALHOST, 4321).into();
        let endpoint = BridgeEndpoint::new(local, "super-secret-token").expect("endpoint");
        let printed = format!("{endpoint:?}");
        assert!(!printed.contains("super-secret-token"), "{printed}");
        assert!(printed.contains("redacted"), "{printed}");
        assert!(printed.contains("4321"), "the address stays diagnosable");
    }

    #[test]
    fn a_chunked_read_is_decoded_rather_than_reported_as_an_outage() {
        // The service answers GET reads with `Transfer-Encoding: chunked` and no
        // `Content-Length`. Deciding completion by declared length alone made
        // the read run to EOF and report `authority_unavailable` â€” a working
        // service looking like a missing one.
        let body = r#"{"activeProject":"nous"}"#;
        let raw = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n{}\r\n0\r\n\r\n",
            body.len(),
            body
        );
        let responder = respond_with(Box::leak(raw.into_boxed_str()));
        let authority = authority_for(responder.address);
        assert_eq!(
            authority.read("/api/project", "s1"),
            Ok((200, body.to_string()))
        );
    }

    #[test]
    fn a_read_reports_the_services_own_refusal_rather_than_an_outage() {
        // 401 and "could not reach the service" are different facts, and the UI
        // says different things about them.
        let raw = "HTTP/1.1 401 Unauthorized\r\nContent-Length: 2\r\n\r\n{}";
        let responder = respond_with(raw);
        let authority = authority_for(responder.address);
        assert_eq!(authority.read("/api/project", "s1"), Ok((401, "{}".into())));
    }

    #[test]
    fn a_read_still_refuses_a_forbidden_path_and_a_hostile_session() {
        let authority = authority_for("127.0.0.1:1".parse().unwrap());
        assert_eq!(
            authority.read("/api/project/switch", "s1"),
            Err(Refusal::UnsupportedOperation)
        );
        assert_eq!(
            authority.read("/api/project", "\r\nInjected: yes"),
            Err(Refusal::IdentityMismatch)
        );
    }

    #[test]
    fn an_oversized_response_is_refused_rather_than_buffered() {
        // Larger than the read cap: an endpoint must not be able to make this
        // process allocate without bound, and a truncated read must not be
        // parsed as if it were the whole answer.
        let body = "x".repeat(super::MAX_RESPONSE_BYTES + 1024);
        let raw = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{}",
            body.len(),
            body
        );
        let responder = respond_with(Box::leak(raw.into_boxed_str()));
        let authority = authority_for(responder.address);
        assert_eq!(
            authority.read("/api/project", "s1"),
            Err(Refusal::AuthorityUnavailable)
        );
    }

    #[test]
    fn start_context_reads_admitted_schema_v2_intent_with_auth_and_session_headers() {
        let body = serde_json::json!({
            "contractVersion": "nous_local_host/v1",
            "status": "admitted",
            "intent": {
                "schemaVersion": "2",
                "projectId": "nous",
                "sessionId": "s1",
                "executionId": "exec.k5.1",
                "taskId": "task.k5.1",
                "hostCapsuleDigest": "a".repeat(64),
                "taskContext": {
                    "contractVersion": "context_mandatory_task_projection/v1",
                    "watermark": "10",
                    "compiled": {
                        "contractVersion": "context_task/v1",
                        "capsuleId": "capsule.k5.1",
                        "capsuleDigest": "b".repeat(64),
                        "records": []
                    }
                }
            }
        })
        .to_string();
        let responder = respond_with(Box::leak(ok_body(&body).into_boxed_str()));
        let intent = authority_for(responder.address)
            .read_start_context("exec.k5.1", "s1")
            .expect("admitted v2 start-context");
        assert_eq!(intent["schemaVersion"], "2");
        assert_eq!(intent["executionId"], "exec.k5.1");
        assert_eq!(
            intent["taskContext"]["compiled"]["capsuleId"],
            "capsule.k5.1"
        );
        let seen = responder.handle.join().expect("responder thread");
        assert!(seen.starts_with("GET /api/host-control/start-context?executionId=exec.k5.1 HTTP/1.1\r\n"));
        assert!(seen.contains("Authorization: Bearer test-token\r\n"));
        assert!(seen.contains("X-Nous-Session: s1\r\n"));
    }

    #[test]
    fn start_context_fails_closed_on_refusals_v1_mismatch_bad_ids_and_timeout() {
        assert!(super::START_CONTEXT_DEADLINE <= Duration::from_secs(2));
        let offline = authority_for("127.0.0.1:1".parse().unwrap());
        assert_eq!(
            offline.read_start_context("bad id", "s1"),
            Err(Refusal::IdentityMismatch)
        );
        assert_eq!(
            offline.read_start_context("exec.1", "bad\r\nsession"),
            Err(Refusal::IdentityMismatch)
        );

        let refused = respond_with(Box::leak(
            ok_body(r#"{"contractVersion":"nous_local_host/v1","status":"refused","reason":"context_incomplete"}"#)
                .into_boxed_str(),
        ));
        assert_eq!(
            authority_for(refused.address).read_start_context("exec.1", "s1"),
            Err(Refusal::ContextIncomplete)
        );
        let _ = refused.handle.join();

        let v1_only = respond_with(Box::leak(
            ok_body(r#"{"contractVersion":"nous_local_host/v1","status":"admitted","intent":{"schemaVersion":"1","executionId":"exec.1","taskContext":{}}}"#)
                .into_boxed_str(),
        ));
        assert_eq!(
            authority_for(v1_only.address).read_start_context("exec.1", "s1"),
            Err(Refusal::ContextIncomplete)
        );
        let _ = v1_only.handle.join();

        let mismatched = respond_with(Box::leak(
            ok_body(r#"{"contractVersion":"nous_local_host/v1","status":"admitted","intent":{"schemaVersion":"2","executionId":"other.exec","taskContext":{}}}"#)
                .into_boxed_str(),
        ));
        assert_eq!(
            authority_for(mismatched.address).read_start_context("exec.1", "s1"),
            Err(Refusal::IdentityMismatch)
        );
        let _ = mismatched.handle.join();

        // Stalled/trickling endpoint cannot block past the bounded start-context timeout.
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind loopback");
        let address = listener.local_addr().expect("local address");
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_flag = stop.clone();
        thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            while !stop_flag.load(std::sync::atomic::Ordering::Relaxed) {
                if stream.write_all(b"H").is_err() {
                    return;
                }
                let _ = stream.flush();
                thread::sleep(Duration::from_millis(40));
            }
        });
        let started = Instant::now();
        let res = authority_for(address).read_start_context_with_timeout(
            "exec.1",
            "s1",
            Duration::from_millis(120),
        );
        let elapsed = started.elapsed();
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        assert_eq!(res, Err(Refusal::AuthorityUnavailable));
        assert!(
            elapsed < Duration::from_millis(800),
            "start-context read took too long: {elapsed:?}"
        );
    }
}
