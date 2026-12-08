//! Bounded first-prompt pickup and formatting of Nous K5 compiled task context.
//!
//! Fetches `GET /api/host-control/start-context?executionId=<id>` within a hard
//! 2-second wall-clock bound via [`LocalAdmissionAuthority`], validates that
//! the delivered intent is a secret-free `schemaVersion: "2"` `context_task/v1`
//! projection, and formats a deterministic metadata-only text block capped at
//! 8 KiB (`8_192` bytes) for attachment to a thread's **first** `session/prompt`.
//!
//! Any refusal, missing context, timeout, secret indicator, or malformed field
//! fails closed (`k5_attached = false`, no block prepended) without stalling
//! the operator's turn or mutating `thread.messages`.

use super::handoff_capsule::HandoffContextSummaryDto;
use crate::bridge::START_CONTEXT_DEADLINE;
use crate::endpoint::LocalAdmissionAuthority;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;

/// Hard wall-clock ceiling (`<= 2s`) for K5 `start-context` pickup.
pub const K5_START_CONTEXT_TIMEOUT: Duration = START_CONTEXT_DEADLINE;

/// Hard UTF-8 byte ceiling (`8 KiB`) for the injected K5 context block.
pub const MAX_K5_CONTEXT_BLOCK_BYTES: usize = 8 * 1024;

pub const K5_BLOCK_HEADER: &str = "[Nous K5 Task Context v1]";
pub const K5_BLOCK_FOOTER: &str = "[/Nous K5 Task Context]";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextStatusDto {
    pub execution_id: String,
    pub k5_attached: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capsule_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub handoff: Option<HandoffContextSummaryDto>,
}

impl ContextStatusDto {
    pub fn absent(execution_id: impl Into<String>) -> Self {
        Self {
            execution_id: execution_id.into(),
            k5_attached: false,
            capsule_id: None,
            handoff: None,
        }
    }

    pub fn with_handoff(mut self, handoff: Option<HandoffContextSummaryDto>) -> Self {
        self.handoff = handoff;
        self
    }

    pub fn emit_payload(&self) -> Value {
        let mut obj = json!({
            "executionId": self.execution_id,
            "kind": "context_status",
            "k5Attached": self.k5_attached,
        });
        if let Some(map) = obj.as_object_mut() {
            if let Some(capsule_id) = &self.capsule_id {
                map.insert("capsuleId".into(), json!(capsule_id));
            }
            if let Some(handoff) = &self.handoff {
                map.insert("handoff".into(), json!(handoff));
            }
        }
        obj
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct K5PromptAttachment {
    pub k5_attached: bool,
    pub capsule_id: Option<String>,
    pub context_block: Option<String>,
}

impl K5PromptAttachment {
    pub fn absent() -> Self {
        Self {
            k5_attached: false,
            capsule_id: None,
            context_block: None,
        }
    }

    pub fn status_dto(&self, execution_id: &str) -> ContextStatusDto {
        ContextStatusDto {
            execution_id: execution_id.to_string(),
            k5_attached: self.k5_attached,
            capsule_id: if self.k5_attached {
                self.capsule_id.clone()
            } else {
                None
            },
            handoff: None,
        }
    }
}

pub fn is_k5_context_echo(text: &str) -> bool {
    text.trim_start().starts_with(K5_BLOCK_HEADER)
}

fn is_meta_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
        && !has_secret_indicator(value)
}

fn is_reason_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        && !has_secret_indicator(value)
}

fn is_hex64(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn has_secret_indicator(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    [
        "sk-",
        "sk_live",
        "sk_test",
        "xai-",
        "aiza",
        "ghp_",
        "glpat-",
        "bearer",
        "secret",
        "password",
        "api_key",
        "apikey",
        "access_token",
        "refresh_token",
        "auth_token",
        "client_secret",
        "private_key",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
}

fn is_valid_priority(value: &str) -> bool {
    matches!(value, "P0" | "P1" | "P2" | "P3" | "P4" | "P5" | "P6")
}

fn is_valid_state(value: &str) -> bool {
    matches!(value, "current" | "stale" | "unavailable" | "conflicted")
}

/// Validate a schemaVersion `"2"` K5 `start-context` intent and build a
/// deterministic metadata-only text block (`<= MAX_K5_CONTEXT_BLOCK_BYTES`) plus
/// the verified `capsule_id`. Returns `None` fail-closed on any violation.
pub fn build_k5_context_block(execution_id: &str, intent: &Value) -> Option<(String, String)> {
    let intent_obj = intent.as_object()?;
    if intent_obj.get("schemaVersion").and_then(Value::as_str) != Some("2") {
        return None;
    }
    if intent_obj.get("executionId").and_then(Value::as_str) != Some(execution_id) {
        return None;
    }
    let project_id = intent_obj
        .get("projectId")
        .and_then(Value::as_str)
        .filter(|s| is_meta_id(s))?;
    let task_id = intent_obj
        .get("taskId")
        .and_then(Value::as_str)
        .filter(|s| is_meta_id(s))?;
    let host_capsule_digest = intent_obj
        .get("hostCapsuleDigest")
        .and_then(Value::as_str)
        .filter(|s| is_hex64(s))?;

    let task_ctx = intent_obj.get("taskContext")?.as_object()?;
    if task_ctx.get("contractVersion").and_then(Value::as_str)
        != Some("context_mandatory_task_projection/v1")
    {
        return None;
    }
    let watermark = task_ctx
        .get("watermark")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_digit()))?;

    let compiled = task_ctx.get("compiled")?.as_object()?;
    if compiled.get("contractVersion").and_then(Value::as_str) != Some("context_task/v1") {
        return None;
    }
    if compiled.get("projectId").and_then(Value::as_str) != Some(project_id)
        || compiled.get("taskId").and_then(Value::as_str) != Some(task_id)
    {
        return None;
    }
    let capsule_id = compiled
        .get("capsuleId")
        .and_then(Value::as_str)
        .filter(|s| is_meta_id(s))?;
    let capsule_generation = compiled
        .get("capsuleGeneration")
        .and_then(Value::as_u64)
        .filter(|g| (1..=100_000).contains(g))?;
    let capsule_digest = compiled
        .get("capsuleDigest")
        .and_then(Value::as_str)
        .filter(|s| is_hex64(s))?;
    let dependency_digest = compiled
        .get("dependencyDigest")
        .and_then(Value::as_str)
        .filter(|s| is_hex64(s))?;

    let records = compiled.get("records").and_then(Value::as_array)?;
    let mut lines = Vec::with_capacity(records.len());
    for record in records {
        let rec = record.as_object()?;
        if rec.get("projectId").and_then(Value::as_str) != Some(project_id) {
            return None;
        }
        let record_id = rec
            .get("recordId")
            .and_then(Value::as_str)
            .filter(|s| is_meta_id(s))?;
        let version = rec
            .get("version")
            .and_then(Value::as_u64)
            .filter(|v| (1..=100_000).contains(v))?;
        let digest = rec
            .get("digest")
            .and_then(Value::as_str)
            .filter(|s| is_hex64(s))?;
        let priority = rec
            .get("priority")
            .and_then(Value::as_str)
            .filter(|s| is_valid_priority(s))?;
        let authority_class = rec
            .get("authorityClass")
            .and_then(Value::as_str)
            .filter(|s| is_reason_token(s))?;
        let state = rec
            .get("state")
            .and_then(Value::as_str)
            .filter(|s| is_valid_state(s))?;
        let reasons_arr = rec.get("inclusionReasons").and_then(Value::as_array)?;
        if reasons_arr.is_empty() || reasons_arr.len() > 16 {
            return None;
        }
        let mut reasons = Vec::with_capacity(reasons_arr.len());
        for reason_val in reasons_arr {
            let token = reason_val.as_str().filter(|s| is_reason_token(s))?;
            reasons.push(token);
        }
        let pass_note = match rec.get("maySupportPass") {
            None => "",
            Some(Value::Bool(false)) => "; maySupportPass=false",
            Some(Value::Bool(true)) => "; maySupportPass=true",
            Some(_) => return None,
        };
        let short_digest = &digest[..12];
        lines.push(format!(
            "- [{priority}/{state}] {record_id} v{version} ({authority_class}; reasons={}; digest={short_digest}{pass_note})",
            reasons.join(",")
        ));
    }

    let mut out = format!(
        "{K5_BLOCK_HEADER}\nproject={project_id} task={task_id} execution={execution_id} watermark={watermark}\ncapsule={capsule_id} gen={capsule_generation} digest={capsule_digest} dep={dependency_digest} hostDigest={host_capsule_digest}\nrecords={}\n",
        lines.len()
    );
    if out.len() + K5_BLOCK_FOOTER.len() > MAX_K5_CONTEXT_BLOCK_BYTES {
        return None;
    }

    let total_records = lines.len();
    let mut omitted_after: Option<usize> = None;
    for (idx, line) in lines.iter().enumerate() {
        let remaining_after = total_records.saturating_sub(idx + 1);
        let suffix = if remaining_after > 0 {
            format!("\n... (+{remaining_after} records omitted for 8 KiB cap)\n{K5_BLOCK_FOOTER}")
        } else {
            format!("\n{K5_BLOCK_FOOTER}")
        };
        let addition_len = if idx == 0 {
            line.len()
        } else {
            1 + line.len()
        };
        if out.len() + addition_len + suffix.len() > MAX_K5_CONTEXT_BLOCK_BYTES {
            omitted_after = Some(total_records - idx);
            break;
        }
        if idx > 0 {
            out.push('\n');
        }
        out.push_str(line);
    }

    if let Some(omitted) = omitted_after {
        let notice = if lines.is_empty() || omitted == total_records {
            format!("... (+{omitted} records omitted for 8 KiB cap)\n{K5_BLOCK_FOOTER}")
        } else {
            format!("\n... (+{omitted} records omitted for 8 KiB cap)\n{K5_BLOCK_FOOTER}")
        };
        if out.len() + notice.len() > MAX_K5_CONTEXT_BLOCK_BYTES {
            return None;
        }
        out.push_str(&notice);
    } else if !lines.is_empty() {
        out.push('\n');
        out.push_str(K5_BLOCK_FOOTER);
    } else {
        out.push_str(K5_BLOCK_FOOTER);
    }

    if out.len() > MAX_K5_CONTEXT_BLOCK_BYTES {
        return None;
    }
    Some((out, capsule_id.to_string()))
}

/// Perform a bounded first-prompt K5 lookup against [`LocalAdmissionAuthority`].
/// Always fails closed to [`K5PromptAttachment::absent()`] when unavailable,
/// unauthenticated, refused, timed out, or malformed.
pub fn fetch_first_prompt_k5_context(
    authority: &LocalAdmissionAuthority,
    execution_id: &str,
    session_token: &str,
    timeout: Duration,
) -> K5PromptAttachment {
    if execution_id.is_empty() || session_token.is_empty() || timeout.is_zero() {
        return K5PromptAttachment::absent();
    }
    let result = if timeout >= K5_START_CONTEXT_TIMEOUT {
        authority.read_start_context(execution_id, session_token)
    } else {
        authority.read_start_context_with_timeout(execution_id, session_token, timeout)
    };
    let Ok(intent) = result else {
        return K5PromptAttachment::absent();
    };
    let Some((context_block, capsule_id)) = build_k5_context_block(execution_id, &intent) else {
        return K5PromptAttachment::absent();
    };
    K5PromptAttachment {
        k5_attached: true,
        capsule_id: Some(capsule_id),
        context_block: Some(context_block),
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::io::{Read, Write};
    use std::net::{Ipv4Addr, SocketAddr, TcpListener};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread;
    use std::time::Duration;
    use tempfile::TempDir;

    pub(crate) struct MockStartContextEndpoint {
        pub(crate) endpoint_path: PathBuf,
        pub(crate) requests: Arc<AtomicUsize>,
        pub(crate) seen_paths: Arc<Mutex<Vec<String>>>,
        stop: Arc<AtomicBool>,
        address: SocketAddr,
        _dir: TempDir,
    }

    impl Drop for MockStartContextEndpoint {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            // Poke listener so accept loop exits promptly.
            let _ = std::net::TcpStream::connect(self.address);
        }
    }

    pub(crate) fn spawn_mock_start_context_endpoint(
        token: &str,
        response_body: String,
        delay: Duration,
    ) -> MockStartContextEndpoint {
        let dir = tempfile::tempdir().expect("tempdir for mock endpoint");
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind loopback");
        let address = listener.local_addr().expect("local addr");
        let endpoint_path = dir.path().join("host-endpoint.json");
        std::fs::write(
            &endpoint_path,
            serde_json::json!({
                "bind": "127.0.0.1",
                "port": address.port(),
                "token": token,
            })
            .to_string(),
        )
        .expect("write mock host-endpoint.json");

        let requests = Arc::new(AtomicUsize::new(0));
        let seen_paths = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let req_counter = Arc::clone(&requests);
        let paths_log = Arc::clone(&seen_paths);
        let stop_flag = Arc::clone(&stop);
        let expected_auth = format!("Authorization: Bearer {token}");

        thread::spawn(move || {
            for incoming in listener.incoming() {
                if stop_flag.load(Ordering::Relaxed) {
                    break;
                }
                let Ok(mut stream) = incoming else { break };
                let _ = stream.set_read_timeout(Some(Duration::from_millis(200)));
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                if n == 0 || stop_flag.load(Ordering::Relaxed) {
                    continue;
                }
                let req_text = String::from_utf8_lossy(&buf[..n]);
                let first_line = req_text.lines().next().unwrap_or("");
                if !first_line.starts_with("GET /api/host-control/start-context?")
                    || !req_text.contains(&expected_auth)
                {
                    let _ = stream.write_all(
                        b"HTTP/1.1 403 Forbidden\r\nContent-Length: 2\r\n\r\n{}",
                    );
                    let _ = stream.flush();
                    continue;
                }
                req_counter.fetch_add(1, Ordering::Relaxed);
                paths_log
                    .lock()
                    .expect("seen_paths")
                    .push(first_line.to_string());
                if !delay.is_zero() {
                    thread::sleep(delay);
                    if stop_flag.load(Ordering::Relaxed) {
                        continue;
                    }
                }
                let reply = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                    response_body.len(),
                    response_body
                );
                let _ = stream.write_all(reply.as_bytes());
                let _ = stream.flush();
            }
        });

        MockStartContextEndpoint {
            endpoint_path,
            requests,
            seen_paths,
            stop,
            address,
            _dir: dir,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::spawn_mock_start_context_endpoint;
    use super::*;
    use std::time::Instant;

    fn sample_v2_intent(execution_id: &str, record_count: usize, capsule_id: &str) -> Value {
        let records: Vec<Value> = (0..record_count)
            .map(|idx| {
                json!({
                    "projectId": "nous",
                    "recordId": format!("desktop.task.1.rec.{idx:03}.{}", "x".repeat(48)),
                    "version": 1,
                    "digest": format!("{:064x}", idx + 1),
                    "priority": if idx < 4 { "P0" } else { "P2" },
                    "authorityClass": "lifecycle_state",
                    "inclusionReasons": [match idx % 4 {
                        0 => "active_task",
                        1 => "acceptance_criterion",
                        2 => "scope_bound",
                        _ => "stop_condition",
                    }],
                    "state": "current",
                })
            })
            .collect();
        json!({
            "schemaVersion": "2",
            "projectId": "nous",
            "sessionId": "desktop.session.1",
            "executionId": execution_id,
            "taskId": "desktop.task.1",
            "hostCapsuleDigest": "a".repeat(64),
            "taskContext": {
                "contractVersion": "context_mandatory_task_projection/v1",
                "watermark": "99",
                "compiled": {
                    "contractVersion": "context_task/v1",
                    "purpose": "task",
                    "projectId": "nous",
                    "taskId": "desktop.task.1",
                    "capsuleId": capsule_id,
                    "capsuleGeneration": 1,
                    "capsuleDigest": "d".repeat(64),
                    "dependencyDigest": "b".repeat(64),
                    "sourceStateDigest": format!("sha256:{}", "c".repeat(64)),
                    "records": records,
                }
            }
        })
    }

    #[test]
    fn k5_block_is_bounded_to_8_kib_and_never_includes_secrets() {
        let oversized_records = sample_v2_intent("desktop.exec.cap", 80, "desktop.capsule.cap");
        let (block, capsule_id) =
            build_k5_context_block("desktop.exec.cap", &oversized_records).expect("k5 block");
        assert_eq!(capsule_id, "desktop.capsule.cap");
        assert!(block.starts_with(K5_BLOCK_HEADER));
        assert!(block.ends_with(K5_BLOCK_FOOTER));
        assert!(
            block.len() <= MAX_K5_CONTEXT_BLOCK_BYTES,
            "K5 block length {} exceeded 8 KiB",
            block.len()
        );
        assert!(
            block.contains("records omitted for 8 KiB cap)"),
            "expected truncation notice when exceeding 8 KiB: {block}"
        );
        assert!(is_k5_context_echo(&block));

        // Any secret indicator anywhere in metadata fails closed cleanly.
        let mut with_secret = sample_v2_intent("desktop.exec.sec", 4, "sk-live-secret-123");
        assert!(build_k5_context_block("desktop.exec.sec", &with_secret).is_none());
        with_secret["taskContext"]["compiled"]["capsuleId"] = json!("desktop.capsule.ok");
        with_secret["taskContext"]["compiled"]["records"][0]["recordId"] = json!("my_api_key_leaked");
        assert!(build_k5_context_block("desktop.exec.sec", &with_secret).is_none());
    }

    #[test]
    fn fetch_first_prompt_k5_context_attaches_admitted_v2_and_fails_closed_on_refusal_and_timeout() {
        let intent = sample_v2_intent("desktop.exec.ok", 4, "desktop.capsule.ok");
        let ok_body = json!({
            "contractVersion": "nous_local_host/v1",
            "status": "admitted",
            "intent": intent,
        })
        .to_string();
        let mock = spawn_mock_start_context_endpoint("tok-k5", ok_body, Duration::ZERO);
        let auth = LocalAdmissionAuthority::with_path(Some(mock.endpoint_path.clone()));
        let attachment = fetch_first_prompt_k5_context(
            &auth,
            "desktop.exec.ok",
            "desktop.session.1",
            K5_START_CONTEXT_TIMEOUT,
        );
        assert!(attachment.k5_attached);
        assert_eq!(attachment.capsule_id.as_deref(), Some("desktop.capsule.ok"));
        let block = attachment.context_block.as_ref().expect("k5 block");
        assert!(block.contains("desktop.task.1.rec.000"));
        assert_eq!(mock.requests.load(std::sync::atomic::Ordering::Relaxed), 1);
        assert_eq!(
            mock.seen_paths.lock().expect("seen_paths").as_slice(),
            &["GET /api/host-control/start-context?executionId=desktop.exec.ok HTTP/1.1"]
        );

        // Refused pickup fails closed cleanly.
        let refused_body = json!({
            "contractVersion": "nous_local_host/v1",
            "status": "refused",
            "reason": "context_incomplete"
        })
        .to_string();
        let refused_mock =
            spawn_mock_start_context_endpoint("tok-ref", refused_body, Duration::ZERO);
        let refused_auth =
            LocalAdmissionAuthority::with_path(Some(refused_mock.endpoint_path.clone()));
        let refused = fetch_first_prompt_k5_context(
            &refused_auth,
            "desktop.exec.ref",
            "desktop.session.1",
            K5_START_CONTEXT_TIMEOUT,
        );
        assert_eq!(refused, K5PromptAttachment::absent());

        // Stalled pickup fails closed within the bounded timeout.
        let slow_body = json!({
            "contractVersion": "nous_local_host/v1",
            "status": "admitted",
            "intent": sample_v2_intent("desktop.exec.slow", 1, "desktop.capsule.slow"),
        })
        .to_string();
        let slow_mock =
            spawn_mock_start_context_endpoint("tok-slow", slow_body, Duration::from_millis(500));
        let slow_auth = LocalAdmissionAuthority::with_path(Some(slow_mock.endpoint_path.clone()));
        let started = Instant::now();
        let slow = fetch_first_prompt_k5_context(
            &slow_auth,
            "desktop.exec.slow",
            "desktop.session.1",
            Duration::from_millis(120),
        );
        assert_eq!(slow, K5PromptAttachment::absent());
        assert!(started.elapsed() < Duration::from_millis(800));
    }
}
