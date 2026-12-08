//! Local user-directory rendezvous; secrets never enter renderer state or argv.
use crate::bridge::{BridgeEndpoint, HttpAdmissionAuthority};
use crate::contract::{HostControlIdentity, Refusal};
use crate::host::AdmissionAuthority;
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

    /// Whether the service observed this launch reaching its CLI.
    ///
    /// Called by the host's own observation loop, never by the renderer: the
    /// read consumes the signal, so a second caller would take the evidence the
    /// promotion depends on. An unreachable service is not an answer and is
    /// reported as such, leaving the launch on its existing startup deadline.
    pub fn start_readiness(&self, execution_id: &str, session: &str) -> Result<bool, Refusal> {
        self.connect()?.start_readiness(execution_id, session)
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

impl AdmissionAuthority for LocalAdmissionAuthority {
    fn resolve_start(
        &mut self,
        identity: &HostControlIdentity,
    ) -> Result<Option<std::path::PathBuf>, Refusal> {
        self.connect()?.resolve_start(identity)
    }
    fn resolve_resume(&mut self, identity: &HostControlIdentity) -> Result<String, Refusal> {
        self.connect()?.resolve_resume(identity)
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
    fn local_handoff_reaches_the_real_typescript_route() {
        use std::io::{BufRead, BufReader};
        use std::process::{Command, Stdio};
        let root = std::env::temp_dir().join(format!("nous-wire-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let mut child = Command::new("node")
            .current_dir(repo)
            .args([
                "--import",
                "tsx",
                "scripts/acceptance/native-admission-fixture.ts",
            ])
            .arg(&root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("installed Node and tsx");
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut line = String::new();
            let _ = BufReader::new(stdout).read_line(&mut line);
            let _ = tx.send(line);
        });
        let ready = rx.recv_timeout(std::time::Duration::from_secs(10));
        if ready.as_deref() != Ok("ready\n") {
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_dir_all(&root);
            panic!("TypeScript admission fixture did not become ready");
        }
        let mut authority = LocalAdmissionAuthority {
            path: Some(root.join("nous/host-endpoint.json")),
        };
        let identity = HostControlIdentity {
            project_id: "p1".into(),
            session_id: "s1".into(),
            execution_id: "e1".into(),
        };
        let admitted = authority.resolve_start(&identity);
        let resume = authority.resolve_resume(&identity);
        let mut foreign = identity.clone();
        foreign.session_id = "foreign".into();
        let refused = authority.resolve_start(&foreign);
        drop(child.stdin.take());
        let stopped = child.wait().unwrap();
        let removed = !root.join("nous/host-endpoint.json").exists();
        fs::remove_dir_all(root).unwrap();
        // The whole chain, in one assertion: the TypeScript route names the
        // project directory, it survives the wire, and this host accepts it as
        // one it may launch into. Without it the CLI starts outside its
        // project and never finds the hook that collects its context.
        assert_eq!(admitted, Ok(Some(repo.to_path_buf())));
        assert_eq!(resume, Err(Refusal::ResumeUnavailable));
        assert_eq!(refused, Err(Refusal::NotAdmitted));
        assert!(stopped.success());
        assert!(removed);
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
    fn missing_endpoint_refuses_both_operations() {
        let path = std::env::temp_dir().join(format!("missing-{}", Uuid::new_v4()));
        let mut authority = LocalAdmissionAuthority { path: Some(path) };
        let identity = HostControlIdentity {
            project_id: "p1".into(),
            session_id: "s1".into(),
            execution_id: "e1".into(),
        };
        assert_eq!(
            authority.resolve_start(&identity),
            Err(Refusal::AuthorityUnavailable)
        );
        assert_eq!(
            authority.resolve_resume(&identity),
            Err(Refusal::AuthorityUnavailable)
        );
    }
}
