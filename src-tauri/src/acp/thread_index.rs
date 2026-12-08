//! Bounded host-local ACP thread index for post-restart session rehydration (v2.4 `H9`).
//!
//! Persists at most `MAX_THREAD_INDEX_ENTRIES` (`200`) metadata-only rows under the
//! host app data directory (`acp-thread-index.json`). Carries zero prompts, messages,
//! thinking prose, raw filesystem paths, or secrets (`cwd` is stored strictly as a
//! lowercase SHA-256 hex digest).

use crate::acp::provider_env::ActiveSource;
use crate::acp::usable_id;
use crate::settings_store::{default_app_data_dir, looks_like_raw_secret_token, DESK_HARNESS_IDS};
use serde::{Deserialize, Serialize};
use std::fs::{self, symlink_metadata, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_THREAD_INDEX_ENTRIES: usize = 200;
const MAX_INDEX_FILE_BYTES: u64 = 256 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResumableThreadRow {
    pub execution_id: String,
    pub harness: String,
    pub acp_session_id: String,
    pub cwd_digest: String,
    pub title: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_sha: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_sha: Option<String>,
    pub active_source: ActiveSource,
    pub updated_at: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ThreadIndexDocument {
    #[serde(default = "default_version")]
    version: u32,
    #[serde(default)]
    entries: Vec<ResumableThreadRow>,
}

const fn default_version() -> u32 {
    1
}

pub fn default_thread_index_path() -> PathBuf {
    default_app_data_dir().join("acp-thread-index.json")
}

/// Pure FIPS 180-4 SHA-256 hex digest (zero external crate dependency).
pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for (i, word) in chunk.as_chunks::<4>().0.iter().enumerate() {
            w[i] = u32::from_be_bytes(*word);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = String::with_capacity(64);
    for word in h {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{word:08x}");
    }
    out
}

pub fn compute_cwd_digest(cwd: &Path) -> String {
    let canonical = fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
    let normalized = canonical.to_string_lossy().replace('\\', "/");
    sha256_hex(normalized.as_bytes())
}

pub fn now_iso8601_utc() -> String {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let total_secs = dur.as_secs() as i64;
    let millis = dur.subsec_millis();
    let days = total_secs.div_euclid(86_400);
    let rem = total_secs.rem_euclid(86_400);
    let hour = rem / 3600;
    let minute = (rem % 3600) / 60;
    let second = rem % 60;

    // Howard Hinnant's civil_from_days algorithm (proleptic Gregorian UTC).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

/// Metadata-only bounded title for persisted index entries (never derived from
/// raw user prompts, assistant messages, thinking prose, or filesystem paths).
pub fn safe_persisted_thread_title(harness: &str) -> String {
    match harness {
        "cursor-agent" => "Cursor session".to_string(),
        "grok-build" => "Grok Build session".to_string(),
        "agy" => "Antigravity session".to_string(),
        "claude-code" => "Claude session".to_string(),
        _ => "ACP session".to_string(),
    }
}

fn is_hex_n(s: &str, len: usize) -> bool {
    s.len() == len && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_valid_session_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 200
        && !s.chars().any(|c| c.is_control())
        && !looks_like_raw_secret_token(s)
}

fn is_valid_status(s: &str) -> bool {
    matches!(s, "idle" | "waiting" | "running" | "done" | "interrupted")
}

fn sanitize_row(mut row: ResumableThreadRow) -> Option<ResumableThreadRow> {
    if !usable_id(&row.execution_id) {
        return None;
    }
    if !DESK_HARNESS_IDS.contains(&row.harness.as_str()) {
        return None;
    }
    if !is_valid_session_id(&row.acp_session_id) {
        return None;
    }
    if !is_hex_n(&row.cwd_digest, 64) {
        return None;
    }
    row.cwd_digest = row.cwd_digest.to_ascii_lowercase();
    if !is_valid_status(&row.status) {
        return None;
    }
    let trimmed_title = row.title.trim();
    if trimmed_title.is_empty()
        || trimmed_title.len() > 80
        || trimmed_title.contains('/')
        || trimmed_title.contains('\\')
        || trimmed_title.chars().any(|c| c.is_control())
        || looks_like_raw_secret_token(trimmed_title)
    {
        row.title = safe_persisted_thread_title(&row.harness);
    } else {
        row.title = trimmed_title.to_string();
    }
    if let Some(ref sha) = row.base_sha {
        if !is_hex_n(sha.trim(), 40) {
            return None;
        }
        row.base_sha = Some(sha.trim().to_ascii_lowercase());
    }
    if let Some(ref sha) = row.head_sha {
        if !is_hex_n(sha.trim(), 40) {
            return None;
        }
        row.head_sha = Some(sha.trim().to_ascii_lowercase());
    }
    if row.updated_at.trim().is_empty() || row.updated_at.len() > 40 {
        row.updated_at = now_iso8601_utc();
    }
    Some(row)
}

#[derive(Clone, Debug)]
pub struct ThreadIndexStore {
    path: PathBuf,
}

impl Default for ThreadIndexStore {
    fn default() -> Self {
        Self::new(default_thread_index_path())
    }
}

impl ThreadIndexStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn load_all(&self) -> Vec<ResumableThreadRow> {
        let Ok(meta) = symlink_metadata(&self.path) else {
            return Vec::new();
        };
        if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > MAX_INDEX_FILE_BYTES {
            return Vec::new();
        }
        let Ok(file) = File::open(&self.path) else {
            return Vec::new();
        };
        let mut bytes = Vec::new();
        if file
            .take(MAX_INDEX_FILE_BYTES + 1)
            .read_to_end(&mut bytes)
            .is_err()
            || bytes.len() as u64 > MAX_INDEX_FILE_BYTES
        {
            return Vec::new();
        }
        let Ok(doc) = serde_json::from_slice::<ThreadIndexDocument>(&bytes) else {
            return Vec::new();
        };
        doc.entries
            .into_iter()
            .filter_map(sanitize_row)
            .take(MAX_THREAD_INDEX_ENTRIES)
            .collect()
    }

    pub fn list_for_cwd(&self, cwd: &Path) -> Vec<ResumableThreadRow> {
        let digest = compute_cwd_digest(cwd);
        self.load_all()
            .into_iter()
            .filter(|row| row.cwd_digest == digest)
            .collect()
    }

    pub fn find_for_cwd(&self, execution_id: &str, cwd: &Path) -> Option<ResumableThreadRow> {
        if !usable_id(execution_id) {
            return None;
        }
        let digest = compute_cwd_digest(cwd);
        self.load_all()
            .into_iter()
            .find(|row| row.execution_id == execution_id && row.cwd_digest == digest)
    }

    pub fn upsert(&self, row: ResumableThreadRow) -> Result<(), &'static str> {
        let clean = sanitize_row(row).ok_or("invalid_thread_index_row")?;
        if let Ok(meta) = symlink_metadata(&self.path) {
            if meta.file_type().is_symlink() {
                return Err("symlink_rejected");
            }
        }
        let mut entries = self.load_all();
        entries.retain(|existing| existing.execution_id != clean.execution_id);
        entries.insert(0, clean);
        if entries.len() > MAX_THREAD_INDEX_ENTRIES {
            entries.truncate(MAX_THREAD_INDEX_ENTRIES);
        }

        let doc = ThreadIndexDocument {
            version: 1,
            entries,
        };
        let payload = serde_json::to_vec_pretty(&doc).map_err(|_| "serialize_failed")?;
        let parent = self.path.parent().ok_or("missing_parent")?;
        fs::create_dir_all(parent).map_err(|_| "mkdir_failed")?;
        let tmp = parent.join(format!(
            ".acp-thread-index.{}.tmp",
            uuid::Uuid::new_v4().simple()
        ));
        {
            let mut file = File::create(&tmp).map_err(|_| "create_tmp_failed")?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = file.set_permissions(fs::Permissions::from_mode(0o600));
            }
            file.write_all(&payload)
                .and_then(|()| file.sync_all())
                .map_err(|_| {
                    let _ = fs::remove_file(&tmp);
                    "write_tmp_failed"
                })?;
        }
        fs::rename(&tmp, &self.path).map_err(|_| {
            let _ = fs::remove_file(&tmp);
            "rename_tmp_failed"
        })?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_hex_matches_nist_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn thread_index_caps_at_200_entries_and_excludes_raw_paths_and_secrets() {
        let dir = tempfile::tempdir().expect("tempdir");
        let index = ThreadIndexStore::new(dir.path().join("acp-thread-index.json"));
        let ws = dir.path().join("secret-workspace-folder");
        fs::create_dir_all(&ws).unwrap();
        let digest = compute_cwd_digest(&ws);

        for idx in 0..215 {
            index
                .upsert(ResumableThreadRow {
                    execution_id: format!("exec-{idx:03}"),
                    harness: "cursor-agent".into(),
                    acp_session_id: format!("sess-{idx:03}"),
                    cwd_digest: digest.clone(),
                    title: safe_persisted_thread_title("cursor-agent"),
                    status: "waiting".into(),
                    base_sha: Some("a".repeat(40)),
                    head_sha: Some("b".repeat(40)),
                    active_source: ActiveSource::CliLogin,
                    updated_at: now_iso8601_utc(),
                })
                .expect("upsert");
        }

        let listed = index.list_for_cwd(&ws);
        assert_eq!(listed.len(), MAX_THREAD_INDEX_ENTRIES);
        assert_eq!(listed[0].execution_id, "exec-214");
        assert!(index.find_for_cwd("exec-000", &ws).is_none());
        assert!(index.find_for_cwd("exec-214", &ws).is_some());

        let disk_text = fs::read_to_string(index.path()).expect("read index json");
        assert!(!disk_text.contains("secret-workspace-folder"));
    }
}

#[cfg(test)]
pub(in crate::acp) mod test_support {
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    pub(in crate::acp) struct StubAdmissionServer {
        stop: Arc<AtomicBool>,
        addr: SocketAddr,
        pub(in crate::acp) endpoint_file: PathBuf,
    }

    impl Drop for StubAdmissionServer {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            let _ = TcpStream::connect(self.addr);
        }
    }

    pub(in crate::acp) fn spawn_wp12_admission_server(dir: &Path) -> StubAdmissionServer {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind stub admission");
        let addr = listener.local_addr().expect("local addr");
        let endpoint_file = dir.join("host-endpoint.json");
        std::fs::write(
            &endpoint_file,
            serde_json::to_vec(&json!({
                "bind": "127.0.0.1",
                "port": addr.port(),
                "token": "wp12-stub-endpoint-token",
            }))
            .unwrap(),
        )
        .unwrap();

        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = Arc::clone(&stop);
        let counter = Arc::new(AtomicUsize::new(1));
        std::thread::spawn(move || {
            for incoming in listener.incoming() {
                if stop_bg.load(Ordering::Relaxed) {
                    break;
                }
                let Ok(mut stream) = incoming else { break };
                if stop_bg.load(Ordering::Relaxed) {
                    break;
                }
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let (code, body) = if first_line.starts_with("POST /api/host-control/session/start ")
                {
                    let seq = counter.fetch_add(1, Ordering::SeqCst);
                    (
                        200,
                        format!(
                            r#"{{"status":"started","executionId":"wp12.exec.{seq:02}","taskId":"wp12.task.{seq:02}"}}"#
                        ),
                    )
                } else if first_line.starts_with("POST /api/host-control/acp-activity ") {
                    (200, r#"{"ok":true}"#.to_string())
                } else {
                    (
                        404,
                        r#"{"status":"refused","reason":"not_admitted"}"#.to_string(),
                    )
                };
                let resp = format!(
                    "HTTP/1.1 {code} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
            }
        });

        StubAdmissionServer {
            stop,
            addr,
            endpoint_file,
        }
    }
}
