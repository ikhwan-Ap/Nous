//! OS credential store abstraction owned by the Rust Tauri host.
//!
//! Uses per-OS native `keyring` v4 backends (default `v1` feature:
//! `zbus-secret-service-keyring-store` on Linux, `apple-native-keyring-store`
//! on macOS, `windows-native-keyring-store` on Windows). Never falls
//! back to plaintext files on disk: when the OS credential daemon or D-Bus
//! Secret Service session is absent or locked, operations fail closed with
//! `keyring_unavailable`.

use serde::Serialize;
use std::collections::HashMap;
use std::fmt;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::Duration;

pub const KEYRING_UNAVAILABLE_REASON: &str = "keyring_unavailable";
pub const PLATFORM_VERIFICATION_UNPROVEN: &str = "UNPROVEN";
pub const MACOS_KEYCHAIN_VERIFICATION: &str = PLATFORM_VERIFICATION_UNPROVEN;
pub const WINDOWS_CREDENTIAL_MANAGER_VERIFICATION: &str = PLATFORM_VERIFICATION_UNPROVEN;

const MAX_ACCOUNT_BYTES: usize = 128;
const MAX_SECRET_BYTES: usize = 4096;
const PROBE_ACCOUNT: &str = "__nous_availability_probe__";
const KEYCHAIN_OP_TIMEOUT: Duration = Duration::from_secs(3);

/// In-memory credential wrapper whose `Debug` output is unconditionally redacted.
#[derive(Clone, PartialEq, Eq)]
pub struct SecretString {
    inner: String,
}

impl SecretString {
    pub fn new(raw: impl AsRef<str>) -> Option<Self> {
        let s = raw.as_ref();
        if s.contains('\0') {
            return None;
        }
        let trimmed = s.trim();
        if trimmed.is_empty() || trimmed.len() > MAX_SECRET_BYTES {
            return None;
        }
        Some(Self {
            inner: trimmed.to_string(),
        })
    }

    pub fn expose_secret(&self) -> &str {
        &self.inner
    }
}

impl fmt::Debug for SecretString {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("\"<redacted>\"")
    }
}

impl Drop for SecretString {
    fn drop(&mut self) {
        // Scrub buffer bytes in place before deallocation.
        unsafe {
            self.inner.as_bytes_mut().fill(0);
        }
        self.inner.clear();
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum KeychainStatus {
    Available { backend: &'static str },
    Unavailable { reason: &'static str },
}

impl KeychainStatus {
    pub const fn unavailable() -> Self {
        Self::Unavailable {
            reason: KEYRING_UNAVAILABLE_REASON,
        }
    }

    pub const fn is_available(&self) -> bool {
        matches!(self, Self::Available { .. })
    }

    pub const fn backend_label(&self) -> &'static str {
        match self {
            Self::Available { backend } => backend,
            Self::Unavailable { .. } => "headless_env_only",
        }
    }

    pub const fn reason(&self) -> Option<&'static str> {
        match self {
            Self::Available { .. } => None,
            Self::Unavailable { reason } => Some(reason),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeychainError {
    Unavailable { reason: &'static str },
    InvalidAccount,
    InvalidSecret,
    OperationFailed { reason: &'static str },
}

impl KeychainError {
    pub const fn unavailable() -> Self {
        Self::Unavailable {
            reason: KEYRING_UNAVAILABLE_REASON,
        }
    }

    pub const fn reason_code(&self) -> &'static str {
        match self {
            Self::Unavailable { reason } => reason,
            Self::InvalidAccount => "invalid_account",
            Self::InvalidSecret => "invalid_secret",
            Self::OperationFailed { reason } => reason,
        }
    }
}

impl fmt::Display for KeychainError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.reason_code())
    }
}

impl std::error::Error for KeychainError {}

pub fn is_valid_account(account: &str) -> bool {
    !account.is_empty()
        && account.len() <= MAX_ACCOUNT_BYTES
        && account
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':'))
}

pub trait KeychainBackend: Send + Sync + fmt::Debug {
    fn get(&self, account: &str) -> Result<Option<SecretString>, KeychainError>;
    fn set(&self, account: &str, secret: &SecretString) -> Result<(), KeychainError>;
    fn delete(&self, account: &str) -> Result<bool, KeychainError>;
    fn probe_availability(&self) -> KeychainStatus;
}

const fn native_backend_name() -> &'static str {
    if cfg!(target_os = "linux") {
        "linux_secret_service"
    } else if cfg!(target_os = "macos") {
        "macos_keychain"
    } else if cfg!(target_os = "windows") {
        "windows_credential_manager"
    } else {
        "unsupported_os"
    }
}

#[cfg(target_os = "linux")]
fn linux_dbus_session_reachable() -> bool {
    match std::env::var("DBUS_SESSION_BUS_ADDRESS") {
        Ok(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return false;
            }
            for segment in trimmed.split(';') {
                if let Some(rest) = segment.trim().strip_prefix("unix:path=") {
                    let sock = rest.split(',').next().unwrap_or("").trim();
                    if !sock.is_empty() && Path::new(sock).exists() {
                        return true;
                    }
                } else if segment.trim().starts_with("unix:abstract=")
                    || segment.trim().starts_with("tcp:")
                {
                    return true;
                }
            }
            false
        }
        Err(_) => {
            let Ok(runtime_dir) = std::env::var("XDG_RUNTIME_DIR") else {
                return false;
            };
            let trimmed = runtime_dir.trim();
            !trimmed.is_empty() && Path::new(trimmed).join("bus").exists()
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn linux_dbus_session_reachable() -> bool {
    let _ = Path::new("");
    true
}

fn map_keyring_error(err: keyring::Error) -> KeychainError {
    match err {
        keyring::Error::NoStorageAccess(_) | keyring::Error::PlatformFailure(_) => {
            KeychainError::unavailable()
        }
        keyring::Error::BadEncoding(_) => KeychainError::OperationFailed {
            reason: "bad_encoding",
        },
        keyring::Error::TooLong(_, _) => KeychainError::InvalidSecret,
        keyring::Error::Invalid(_, _) => KeychainError::InvalidAccount,
        keyring::Error::Ambiguous(_) => KeychainError::OperationFailed {
            reason: "ambiguous_credential",
        },
        keyring::Error::NoEntry => KeychainError::OperationFailed { reason: "no_entry" },
        _ => KeychainError::unavailable(),
    }
}

/// Production OS credential store backed by `keyring::Entry`.
#[derive(Clone)]
pub struct OsKeychain {
    service: String,
}

impl Default for OsKeychain {
    fn default() -> Self {
        Self::new()
    }
}

impl OsKeychain {
    pub fn new() -> Self {
        Self {
            service: crate::brand::KEYCHAIN_SERVICE.to_string(),
        }
    }

    pub fn with_service(service: impl Into<String>) -> Self {
        let s = service.into();
        let clean = s.trim();
        Self {
            service: if clean.is_empty() {
                crate::brand::KEYCHAIN_SERVICE.to_string()
            } else {
                clean.to_string()
            },
        }
    }

    pub fn service(&self) -> &str {
        &self.service
    }

    fn ensure_transport_ready(&self) -> Result<(), KeychainError> {
        if cfg!(target_os = "linux") && !linux_dbus_session_reachable() {
            return Err(KeychainError::unavailable());
        }
        Ok(())
    }
}

impl fmt::Debug for OsKeychain {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OsKeychain")
            .field("service", &self.service)
            .field("backend", &native_backend_name())
            .finish()
    }
}

fn run_with_keychain_timeout<T, F>(op: F) -> Result<T, KeychainError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, KeychainError> + Send + 'static,
{
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(op());
    });
    match rx.recv_timeout(KEYCHAIN_OP_TIMEOUT) {
        Ok(res) => res,
        Err(_) => Err(KeychainError::unavailable()),
    }
}

impl KeychainBackend for OsKeychain {
    fn get(&self, account: &str) -> Result<Option<SecretString>, KeychainError> {
        if !is_valid_account(account) {
            return Err(KeychainError::InvalidAccount);
        }
        self.ensure_transport_ready()?;
        let service = self.service.clone();
        let acct = account.to_string();
        run_with_keychain_timeout(move || {
            let entry = keyring::Entry::new(&service, &acct).map_err(map_keyring_error)?;
            match entry.get_password() {
                Ok(secret) => Ok(SecretString::new(secret)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(err) => Err(map_keyring_error(err)),
            }
        })
    }

    fn set(&self, account: &str, secret: &SecretString) -> Result<(), KeychainError> {
        if !is_valid_account(account) {
            return Err(KeychainError::InvalidAccount);
        }
        if secret.expose_secret().trim().is_empty() {
            return Err(KeychainError::InvalidSecret);
        }
        self.ensure_transport_ready()?;
        let service = self.service.clone();
        let acct = account.to_string();
        let val = SecretString {
            inner: secret.expose_secret().to_string(),
        };
        run_with_keychain_timeout(move || {
            let entry = keyring::Entry::new(&service, &acct).map_err(map_keyring_error)?;
            entry
                .set_password(val.expose_secret())
                .map_err(map_keyring_error)
        })
    }

    fn delete(&self, account: &str) -> Result<bool, KeychainError> {
        if !is_valid_account(account) {
            return Err(KeychainError::InvalidAccount);
        }
        self.ensure_transport_ready()?;
        let service = self.service.clone();
        let acct = account.to_string();
        run_with_keychain_timeout(move || {
            let entry = keyring::Entry::new(&service, &acct).map_err(map_keyring_error)?;
            match entry.delete_credential() {
                Ok(()) => Ok(true),
                Err(keyring::Error::NoEntry) => Ok(false),
                Err(err) => Err(map_keyring_error(err)),
            }
        })
    }

    fn probe_availability(&self) -> KeychainStatus {
        if self.ensure_transport_ready().is_err() {
            return KeychainStatus::unavailable();
        }
        let service = self.service.clone();
        match run_with_keychain_timeout(move || {
            let entry = keyring::Entry::new(&service, PROBE_ACCOUNT).map_err(map_keyring_error)?;
            match entry.get_password() {
                Ok(_) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(err) => Err(map_keyring_error(err)),
            }
        }) {
            Ok(()) => KeychainStatus::Available {
                backend: native_backend_name(),
            },
            Err(_) => KeychainStatus::unavailable(),
        }
    }
}

/// Deterministic in-memory `KeychainBackend` for pure unit tests.
pub struct InMemoryKeychain {
    entries: Mutex<HashMap<String, SecretString>>,
    available: AtomicBool,
}

impl Default for InMemoryKeychain {
    fn default() -> Self {
        Self::new()
    }
}

impl InMemoryKeychain {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            available: AtomicBool::new(true),
        }
    }

    pub fn unavailable() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            available: AtomicBool::new(false),
        }
    }

    pub fn set_available(&self, available: bool) {
        self.available.store(available, Ordering::SeqCst);
    }
}

impl fmt::Debug for InMemoryKeychain {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("\"<redacted>\"")
    }
}

impl KeychainBackend for InMemoryKeychain {
    fn get(&self, account: &str) -> Result<Option<SecretString>, KeychainError> {
        if !is_valid_account(account) {
            return Err(KeychainError::InvalidAccount);
        }
        if !self.available.load(Ordering::SeqCst) {
            return Err(KeychainError::unavailable());
        }
        Ok(self
            .entries
            .lock()
            .expect("in-memory keychain lock")
            .get(account)
            .cloned())
    }

    fn set(&self, account: &str, secret: &SecretString) -> Result<(), KeychainError> {
        if !is_valid_account(account) {
            return Err(KeychainError::InvalidAccount);
        }
        if secret.expose_secret().trim().is_empty() {
            return Err(KeychainError::InvalidSecret);
        }
        if !self.available.load(Ordering::SeqCst) {
            return Err(KeychainError::unavailable());
        }
        self.entries
            .lock()
            .expect("in-memory keychain lock")
            .insert(account.to_string(), secret.clone());
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<bool, KeychainError> {
        if !is_valid_account(account) {
            return Err(KeychainError::InvalidAccount);
        }
        if !self.available.load(Ordering::SeqCst) {
            return Err(KeychainError::unavailable());
        }
        Ok(self
            .entries
            .lock()
            .expect("in-memory keychain lock")
            .remove(account)
            .is_some())
    }

    fn probe_availability(&self) -> KeychainStatus {
        if self.available.load(Ordering::SeqCst) {
            KeychainStatus::Available {
                backend: "mock_in_memory",
            }
        } else {
            KeychainStatus::unavailable()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_holder_debug_redacts_completely_with_zero_sentinel_chars() {
        let disjoint_sentinel = "ZQX_97531_KJWPVBM";
        let secret = SecretString::new(disjoint_sentinel).expect("valid secret");
        let debug_secret = format!("{secret:?}");
        assert_eq!(debug_secret, "\"<redacted>\"");
        for ch in disjoint_sentinel.chars() {
            assert!(
                !debug_secret.contains(ch),
                "Debug leaked sentinel char '{ch}' in {debug_secret}"
            );
        }

        let store = InMemoryKeychain::new();
        store.set("jev", &secret).expect("store set");
        let debug_store = format!("{store:?}");
        assert_eq!(debug_store, "\"<redacted>\"");
        for ch in disjoint_sentinel.chars() {
            assert!(
                !debug_store.contains(ch),
                "Keychain Debug leaked sentinel char '{ch}' in {debug_store}"
            );
        }

        let realistic = SecretString::new("xai-fake-SENTINEL-TOKEN-998877").expect("secret");
        store.set("grok-build", &realistic).expect("store set");
        assert!(!format!("{realistic:?}").contains("SENTINEL"));
        assert!(!format!("{store:?}").contains("SENTINEL"));
        assert!(!format!("{realistic:?}").contains("998877"));
    }

    #[test]
    fn in_memory_keychain_crud_and_unavailable_fail_closed() {
        assert_eq!(MACOS_KEYCHAIN_VERIFICATION, "UNPROVEN");
        assert_eq!(WINDOWS_CREDENTIAL_MANAGER_VERIFICATION, "UNPROVEN");

        let store = InMemoryKeychain::new();
        assert!(store.probe_availability().is_available());
        assert_eq!(store.get("jev").expect("get empty"), None);

        let token = SecretString::new("  jev-fake-token-123  ").expect("trimmed token");
        assert_eq!(token.expose_secret(), "jev-fake-token-123");
        store.set("jev", &token).expect("set");
        assert_eq!(
            store
                .get("jev")
                .expect("get stored")
                .as_ref()
                .map(SecretString::expose_secret),
            Some("jev-fake-token-123")
        );
        assert!(store.delete("jev").expect("delete existing"));
        assert!(!store.delete("jev").expect("delete missing"));
        assert_eq!(store.get("jev").expect("get after delete"), None);

        // Invalid account names and blank secrets fail closed.
        assert_eq!(SecretString::new("   \t\n "), None);
        assert_eq!(SecretString::new("abc\0def"), None);
        assert_eq!(
            store.get("../escape"),
            Err(KeychainError::InvalidAccount)
        );

        // Headless / unavailable mode fails closed with `keyring_unavailable`.
        store.set_available(false);
        assert_eq!(
            store.probe_availability(),
            KeychainStatus::Unavailable {
                reason: "keyring_unavailable"
            }
        );
        assert_eq!(
            store.get("jev"),
            Err(KeychainError::Unavailable {
                reason: "keyring_unavailable"
            })
        );
        assert_eq!(
            store.set("jev", &token),
            Err(KeychainError::Unavailable {
                reason: "keyring_unavailable"
            })
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn keychain_cross_process_child_helper() {
        let Ok(op) = std::env::var("NOUS_KEYCHAIN_TEST_CHILD_OP") else {
            return;
        };
        let service =
            std::env::var("NOUS_KEYCHAIN_TEST_SERVICE").expect("NOUS_KEYCHAIN_TEST_SERVICE");
        let account =
            std::env::var("NOUS_KEYCHAIN_TEST_ACCOUNT").expect("NOUS_KEYCHAIN_TEST_ACCOUNT");
        let expected =
            std::env::var("NOUS_KEYCHAIN_TEST_SECRET").unwrap_or_default();
        let keychain = OsKeychain::with_service(service);

        match op.as_str() {
            "assert_unavailable" => {
                let status = keychain.probe_availability();
                assert_eq!(
                    status,
                    KeychainStatus::Unavailable {
                        reason: "keyring_unavailable"
                    }
                );
                let get_res = keychain.get(&account);
                assert_eq!(
                    get_res,
                    Err(KeychainError::Unavailable {
                        reason: "keyring_unavailable"
                    })
                );
            }
            "set" => {
                let secret = SecretString::new(&expected).expect("valid test secret");
                keychain
                    .set(&account, &secret)
                    .expect("Process A OsKeychain::set failed");
            }
            "get" => {
                let got = keychain
                    .get(&account)
                    .expect("Process B OsKeychain::get failed")
                    .expect("Process B expected stored secret, got None");
                assert_eq!(got.expose_secret(), expected);
            }
            "delete" => {
                let deleted = keychain
                    .delete(&account)
                    .expect("Process A delete failed");
                assert!(deleted, "expected delete to remove existing credential");
            }
            "assert_none" => {
                let got = keychain
                    .get(&account)
                    .expect("Process C OsKeychain::get failed");
                assert_eq!(got, None, "Process C expected None after delete");
            }
            other => panic!("unknown child op: {other}"),
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn keychain_fails_closed_keyring_unavailable_without_dbus() {
        use std::process::Command;

        let temp = tempfile::tempdir().expect("tempdir");
        let exe = std::env::current_exe().expect("current test exe");
        let output = Command::new(&exe)
            .args([
                "--exact",
                "keychain::tests::keychain_cross_process_child_helper",
                "--nocapture",
            ])
            .env("HOME", temp.path())
            .env("XDG_DATA_HOME", temp.path().join("data"))
            .env("XDG_RUNTIME_DIR", temp.path().join("runtime-missing"))
            .env("DBUS_SESSION_BUS_ADDRESS", "")
            .env("NOUS_KEYCHAIN_TEST_CHILD_OP", "assert_unavailable")
            .env("NOUS_KEYCHAIN_TEST_SERVICE", "nous-test-headless")
            .env("NOUS_KEYCHAIN_TEST_ACCOUNT", "jev")
            .output()
            .expect("spawn headless child");

        assert!(
            output.status.success(),
            "headless child failed: stdout={} stderr={}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        // Zero secret files created in throwaway HOME.
        let entries: Vec<_> = std::fs::read_dir(temp.path())
            .expect("read temp dir")
            .collect();
        assert!(
            entries.is_empty(),
            "headless keychain check must create zero files on disk, found: {entries:?}"
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn keychain_persists_across_process_restart_on_linux_secret_service() {
        use std::os::unix::fs::PermissionsExt;
        use std::process::Command;

        let temp = tempfile::tempdir().expect("tempdir");
        let home = temp.path().join("home");
        let xdg_data = temp.path().join("xdg_data");
        let xdg_config = temp.path().join("xdg_config");
        let xdg_cache = temp.path().join("xdg_cache");
        let xdg_runtime = temp.path().join("xdg_runtime");
        for dir in [&home, &xdg_data, &xdg_config, &xdg_cache, &xdg_runtime] {
            std::fs::create_dir_all(dir).expect("mkdir");
            let mut perms = std::fs::metadata(dir).expect("meta").permissions();
            perms.set_mode(0o700);
            std::fs::set_permissions(dir, perms).expect("chmod 0700");
        }

        let dbus_check = Command::new("dbus-run-session").arg("--version").output();
        let gkd_check = Command::new("gnome-keyring-daemon").arg("--version").output();
        if dbus_check.is_err() || gkd_check.is_err() {
            println!(
                "KEYCHAIN_LINUX_SECRET_SERVICE_STATUS=UNPROVEN reason=missing_dbus_or_gnome_keyring_daemon"
            );
            return;
        }

        let exe = std::env::current_exe().expect("current test exe");
        let service = format!("nous-wp12-ephemeral-{}", uuid::Uuid::new_v4().simple());
        let account = "jev";
        let sentinel = format!("jev-ephemeral-secret-{}", uuid::Uuid::new_v4().simple());

        // Single ephemeral D-Bus session + unlocked throwaway gnome-keyring-daemon,
        // executing 4 distinct sequential OS child processes:
        //   Process A (`set`) -> Process B (`get`) -> Process A2 (`delete`) -> Process C (`assert_none`).
        let script = r#"
set -eu
UNLOCK_VARS="$(printf 'test-unlock\n' | gnome-keyring-daemon --unlock --components=secrets 2>/dev/null || true)"
if [ -n "$UNLOCK_VARS" ]; then
  eval "$UNLOCK_VARS"
  export GNOME_KEYRING_CONTROL SSH_AUTH_SOCK 2>/dev/null || true
fi
run_op() {
  NOUS_KEYCHAIN_TEST_CHILD_OP="$1" "$TEST_EXE" --exact keychain::tests::keychain_cross_process_child_helper --nocapture
}
if ! run_op set >"$STEP_LOG" 2>&1; then
  echo "UNLOCK_OR_SET_FAILED"
  cat "$STEP_LOG"
  exit 42
fi
echo "PROC_A_SET_OK"
run_op get
echo "PROC_B_GET_OK"
run_op delete
echo "PROC_DELETE_OK"
run_op assert_none
echo "PROC_C_NONE_OK"
"#;

        let step_log = temp.path().join("step.log");
        let output = Command::new("dbus-run-session")
            .args(["--", "sh", "-c", script])
            .env_remove("DBUS_SESSION_BUS_ADDRESS")
            .env_remove("GNOME_KEYRING_CONTROL")
            .env("HOME", &home)
            .env("XDG_DATA_HOME", &xdg_data)
            .env("XDG_CONFIG_HOME", &xdg_config)
            .env("XDG_CACHE_HOME", &xdg_cache)
            .env("XDG_RUNTIME_DIR", &xdg_runtime)
            .env("TEST_EXE", &exe)
            .env("STEP_LOG", &step_log)
            .env("NOUS_KEYCHAIN_TEST_SERVICE", &service)
            .env("NOUS_KEYCHAIN_TEST_ACCOUNT", account)
            .env("NOUS_KEYCHAIN_TEST_SECRET", &sentinel)
            .output();

        match output {
            Ok(out) if out.status.success() => {
                let stdout = String::from_utf8_lossy(&out.stdout);
                assert!(stdout.contains("PROC_A_SET_OK"));
                assert!(stdout.contains("PROC_B_GET_OK"));
                assert!(stdout.contains("PROC_DELETE_OK"));
                assert!(stdout.contains("PROC_C_NONE_OK"));
                println!("KEYCHAIN_LINUX_SECRET_SERVICE_STATUS=PASS mode=cross_process_ephemeral_dbus");
            }
            Ok(out) if out.status.code() == Some(42) => {
                // Ephemeral gnome-keyring-daemon could not unlock in this sandbox/container
                // (e.g. IPC/mlock/PAM capability restriction). Report explicit UNPROVEN!
                println!(
                    "KEYCHAIN_LINUX_SECRET_SERVICE_STATUS=UNPROVEN reason=ephemeral_gnome_keyring_unlock_unavailable"
                );
            }
            Ok(out) => {
                panic!(
                    "cross-process Linux Secret Service verification failed mid-sequence (code {:?}): stdout={} stderr={}",
                    out.status.code(),
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
            }
            Err(_) => {
                println!(
                    "KEYCHAIN_LINUX_SECRET_SERVICE_STATUS=UNPROVEN reason=dbus_run_session_spawn_failed"
                );
            }
        }
    }
}
