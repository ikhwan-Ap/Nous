//! Local user-directory rendezvous; secrets never enter renderer state or argv.
use crate::bridge::{BridgeEndpoint, HttpAdmissionAuthority};
use crate::contract::Refusal;
use serde::Deserialize;
use std::fs::{symlink_metadata, File};
use std::io::Read;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};

const MAX_HANDOFF_BYTES: u64 = 4096;

#[derive(Deserialize)]
struct Handoff {
    bind: String,
    port: u16,
    token: String,
}

pub fn read_endpoint(path: &Path) -> Option<BridgeEndpoint> {
    let metadata = symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return None;
    }
    let file = File::open(path).ok()?;
    if file.metadata().ok()?.len() > MAX_HANDOFF_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_HANDOFF_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_HANDOFF_BYTES {
        return None;
    }
    let handoff: Handoff = serde_json::from_slice(&bytes).ok()?;
    if handoff.port == 0
        || handoff.token.is_empty()
        || handoff.token.len() > 512
        || !handoff.token.bytes().all(|b| b.is_ascii_graphic())
    {
        return None;
    }
    let ip: IpAddr = if handoff.bind == "localhost" {
        "127.0.0.1"
    } else {
        &handoff.bind
    }
    .parse()
    .ok()?;
    BridgeEndpoint::new(SocketAddr::new(ip, handoff.port), handoff.token).ok()
}

pub struct LocalAdmissionAuthority {
    path: Option<PathBuf>,
}

impl Default for LocalAdmissionAuthority {
    fn default() -> Self {
        let root = std::env::var_os("LOCALAPPDATA")
            .filter(|s| !s.is_empty())
            .or_else(|| std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }));
        Self {
            path: root.map(|p| PathBuf::from(p).join("nous/host-endpoint.json")),
        }
    }
}

impl LocalAdmissionAuthority {
    pub fn with_path(path: Option<PathBuf>) -> Self {
        Self { path }
    }

    /// Read one allow-listed service path using the local handoff credential.
    ///
    /// The credential is re-read per call and never returned: the renderer
    /// receives the service's answer, never the means to ask for itself.
    pub fn read(&self, path: &str, session: &str) -> Result<(u16, String), Refusal> {
        // The allow-list is checked BEFORE connecting. Otherwise a forbidden
        // path would report `authority_unavailable` whenever no service was
        // running, which reads as "try again later" for something that must
        // never be permitted at all.
        if !crate::api_read::is_desktop_read_path(path) {
            return Err(Refusal::UnsupportedOperation);
        }
        self.connect()?.read(path, session)
    }

    pub fn bootstrap_session(&self, session: &str) -> Result<(u16, String), Refusal> {
        self.connect()?.bootstrap_session(session)
    }

    /// Ask lifecycle authority for one admitted interactive execution.
    ///
    /// Fixed path and empty body: this is not a renderer-selected mutation, and
    /// the renderer cannot name project, task, run or execution identity. The
    /// server resolves all of those from the durable session this header names.
    pub fn start_session(&self, session: &str) -> Result<(u16, String), Refusal> {
        self.connect()?.start_session(session)
    }

    pub fn post_acp_activity(&self, session: &str, body: &str) -> Result<(u16, String), Refusal> {
        self.connect()?.post_acp_activity(session, body)
    }

    /// Read the admitted schemaVersion `"2"` K5 start-context intent within
    /// `bridge::START_CONTEXT_DEADLINE`. Fail-closed on any unavailability or refusal.
    pub fn read_start_context(
        &self,
        execution_id: &str,
        session: &str,
    ) -> Result<serde_json::Value, Refusal> {
        self.connect()?.read_start_context(execution_id, session)
    }

    pub fn read_start_context_with_timeout(
        &self,
        execution_id: &str,
        session: &str,
        timeout: std::time::Duration,
    ) -> Result<serde_json::Value, Refusal> {
        self.connect()?
            .read_start_context_with_timeout(execution_id, session, timeout)
    }

    /// Read project-scoped ratified/superseded decisions directly from the
    /// local service (`GET /api/lifecycle/decisions`) within a bounded timeout.
    pub fn read_lifecycle_decisions_with_timeout(
        &self,
        session: &str,
        timeout: std::time::Duration,
    ) -> Result<serde_json::Value, Refusal> {
        self.connect()?
            .read_lifecycle_decisions_with_timeout(session, timeout)
    }

    fn connect(&self) -> Result<HttpAdmissionAuthority, Refusal> {
        // Re-read for each admission attempt: server restart rotates its token.
        self.path
            .as_deref()
            .and_then(read_endpoint)
            .map(HttpAdmissionAuthority::new)
            .ok_or(Refusal::AuthorityUnavailable)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use uuid::Uuid;

    #[test]
    fn reads_the_typescript_handoff_shape_without_exposing_token_in_debug() {
        let root = std::env::temp_dir().join(format!("nous-endpoint-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("nous")).unwrap();
        let path = root.join("nous/host-endpoint.json");
        fs::write(
            &path,
            r#"{"bind":"127.0.0.1","port":4500,"token":"test-private-token"}"#,
        )
        .unwrap();
        let endpoint = read_endpoint(&path).unwrap();
        assert_eq!(endpoint.address().to_string(), "127.0.0.1:4500");
        assert!(!format!("{endpoint:?}").contains("test-private-token"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn absent_malformed_oversized_remote_or_header_injecting_files_refuse() {
        let root = std::env::temp_dir().join(format!("nous-endpoint-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("endpoint.json");
        assert!(read_endpoint(&path).is_none());
        for body in [
            "not json".to_owned(),
            "x".repeat(4097),
            r#"{"bind":"0.0.0.0","port":4500,"token":"test"}"#.to_owned(),
            r#"{"bind":"127.0.0.1","port":0,"token":"test"}"#.to_owned(),
            r#"{"bind":"127.0.0.1","port":4500,"token":"test\r\nInjected:yes"}"#.to_owned(),
            r#"{"bind":"127.0.0.1","port":4500,"token":""}"#.to_owned(),
        ] {
            fs::write(&path, body).unwrap();
            assert!(read_endpoint(&path).is_none());
        }
        assert!(read_endpoint(&root).is_none());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_forbidden_read_is_refused_even_when_no_authority_is_reachable() {
        // Ordering matters: if `connect` ran first, a path that must never be
        // permitted would report `authority_unavailable` while the service was
        // down — a refusal that looks temporary. It is not.
        let authority = LocalAdmissionAuthority {
            path: Some(std::env::temp_dir().join(format!("missing-{}", Uuid::new_v4()))),
        };
        assert_eq!(
            authority.read("/api/project/switch", "s1"),
            Err(Refusal::UnsupportedOperation)
        );
        // An allow-listed path with no reachable authority still reports the
        // outage, so the two failures stay distinguishable.
        assert_eq!(
            authority.read("/api/project", "s1"),
            Err(Refusal::AuthorityUnavailable)
        );
    }

    #[test]
    fn missing_endpoint_refuses_session_operations() {
        let path = std::env::temp_dir().join(format!("missing-{}", Uuid::new_v4()));
        let authority = LocalAdmissionAuthority { path: Some(path) };
        assert_eq!(
            authority.bootstrap_session("s1"),
            Err(Refusal::AuthorityUnavailable)
        );
        assert_eq!(
            authority.start_session("s1"),
            Err(Refusal::AuthorityUnavailable)
        );
    }
}
