//! The Nous desktop host.
//!
//! Wires the adapter to a Tauri window: the window owns the UI, Rust owns the
//! CLI process, and the two speak the `nous_local_host/v1` envelope defined in
//! `docs/plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md`.
//!
//! What this binary deliberately does NOT do yet:
//!
//! - Resolve canonical admission. That requires the trusted TypeScript bridge,
//!   which is separate work; until it exists, `start` is refused with
//!   `authority_unavailable` rather than launching something unadmitted.
//! - Deliver K5 compiled context.
//!
//! Both are refusals, not stubs that pretend to succeed. A host that launched
//! a process while claiming admission it never resolved would be lying in the
//! exact way the contract exists to prevent.

use nous_local_host::contract::{HostControlIdentity, Refusal, Request, Response};
use nous_local_host::discovery::{resolve_from_path, DiscoveryError};
use nous_local_host::host::{AdmissionAuthority, Host};
use nous_local_host::ipc::{allows_navigation, dispatch, CallerContext};
use nous_local_host::pty::PtyTransport;
use std::path::Path;
use std::sync::Mutex;
use tauri::{Manager, State};
use uuid::Uuid;

/// Admission that refuses everything, honestly.
///
/// The real implementation resolves canonical task/run/plan identity through
/// the trusted TypeScript boundary. Until that bridge is built, refusing is the
/// correct behaviour: the alternative is spawning a CLI for work no lifecycle
/// authority admitted.
struct UnavailableAuthority;

impl AdmissionAuthority for UnavailableAuthority {
    fn resolve_start(&mut self, _: &HostControlIdentity) -> Result<(), Refusal> {
        Err(Refusal::AuthorityUnavailable)
    }
    fn resolve_resume(&mut self, _: &HostControlIdentity) -> Result<String, Refusal> {
        Err(Refusal::AuthorityUnavailable)
    }
}

struct HostState {
    host: Mutex<Host>,
    transport: Mutex<PtyTransport>,
}

fn local_caller(window: &tauri::WebviewWindow) -> bool {
    let dev = if cfg!(feature = "custom-protocol") {
        None
    } else {
        window.config().build.dev_url.as_ref()
    };
    window.url().is_ok_and(|url| allows_navigation(&url, dev))
}

/// The single privileged command. One entry point, one envelope, one place
/// where the ordering rules live.
#[tauri::command]
fn host_control(
    window: tauri::WebviewWindow,
    state: State<'_, HostState>,
    request: Request,
) -> Response {
    let caller = CallerContext {
        window_label: if local_caller(&window) {
            window.label()
        } else {
            ""
        },
    };
    let mut host = match state.host.lock() {
        Ok(guard) => guard,
        // A poisoned lock means a previous call panicked mid-operation. The
        // safe answer is to refuse rather than proceed over unknown state.
        Err(_) => return Response::rejected(&request, Refusal::HostUnavailable),
    };
    let mut transport = match state.transport.lock() {
        Ok(guard) => guard,
        Err(_) => return Response::rejected(&request, Refusal::HostUnavailable),
    };
    dispatch(
        &caller,
        &mut host,
        &request,
        &mut UnavailableAuthority,
        &mut *transport,
    )
}

/// Report the host epoch to the authorized window at startup.
///
/// Returned only to that window, and only as a stale-handle fence — it is not
/// a credential and does not substitute for the window capability check.
#[tauri::command]
fn host_epoch(window: tauri::WebviewWindow, state: State<'_, HostState>) -> Option<Uuid> {
    let caller = CallerContext {
        window_label: if local_caller(&window) {
            window.label()
        } else {
            ""
        },
    };
    if !caller.is_operator_window() {
        return None;
    }
    state.host.lock().ok().map(|h| h.epoch())
}

fn main() {
    let epoch = Uuid::new_v4();

    // Resolve the CLI once, at startup, from the trusted local binding. A
    // missing CLI is reported through refusals at call time rather than
    // preventing the window from opening — the user should see a working app
    // that explains the problem, not a process that dies silently.
    let executable = {
        let path_var = std::env::var("PATH").unwrap_or_default();
        let exists = |p: &Path| p.exists();
        match resolve_from_path(&path_var, &exists) {
            Ok(binary) => binary,
            Err(DiscoveryError::NotOnPath) => {
                eprintln!("nous: no coding CLI found on PATH; start will be refused");
                std::path::PathBuf::new()
            }
            Err(DiscoveryError::ShimWithoutBinary) => {
                eprintln!(
                    "nous: a CLI shim is on PATH but its package binary is missing; \
                     start will be refused"
                );
                std::path::PathBuf::new()
            }
        }
    };

    let mut host = Host::new(epoch);
    host.authorize_window();

    let state = HostState {
        host: Mutex::new(host),
        transport: Mutex::new(PtyTransport::new(executable)),
    };

    tauri::Builder::default()
        .manage(state)
        .setup(|app| {
            let config = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == nous_local_host::ipc::OPERATOR_WINDOW_LABEL)
                .ok_or("the operator window is missing from tauri.conf.json")?;
            let dev_url = if cfg!(feature = "custom-protocol") {
                None
            } else {
                app.config().build.dev_url.clone()
            };
            tauri::WebviewWindowBuilder::from_config(app, config)?
                .on_navigation(move |url| allows_navigation(url, dev_url.as_ref()))
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![host_control, host_epoch])
        .run(tauri::generate_context!())
        .expect("failed to start the Nous desktop host");
}
