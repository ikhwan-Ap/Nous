//! The Nous desktop host.
//!
//! FROZEN terminal lane (US-25): kept for the official claude CLI in a terminal;
//! do not extend. Claude on the desk runs over ACP via claude-agent-acp
//! (`acp/harnesses/claude.rs`).
//!
//! Wires the adapter to a Tauri window: the window owns the UI, Rust owns the
//! CLI process, and the two speak the `nous_local_host/v1` envelope defined in
//! `docs/plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md`.
//!
//! What this binary deliberately does NOT do yet:
//!
//! - Deliver K5 compiled context. Admission now uses the local user-directory
//!   handoff and TypeScript resolver. Missing handoff refuses authority;
//!   mandatory V2 context refuses until its native delivery path is wired.
//! - Bind a canonical execution to the window's pane. Terminal replies and
//!   output frames therefore have no production caller yet, so the ConPTY
//!   startup handshake is proven by tests rather than by a shipped launch.
//!
//! Both are refusals, not stubs that pretend to succeed. A host that launched
//! a process while claiming admission it never resolved would be lying in the
//! exact way the contract exists to prevent.

use nous_local_host::acp::{AcpReply, AcpRuntime, HarnessCard, ModelState, ThreadSnapshot};
use nous_local_host::contract::{Operation, Refusal, Request, Response, Status};
use nous_local_host::discovery::{has_acp_cli_on_path, resolve_from_path, DiscoveryError};
use nous_local_host::endpoint::LocalAdmissionAuthority;
use nous_local_host::host::Host;
use nous_local_host::ipc::{allows_navigation, dispatch, CallerContext};
use nous_local_host::pty::PtyTransport;
use nous_local_host::supervisor::{Emission, Supervisor};
use nous_local_host::terminal_reply::{dispatch_terminal_reply, TerminalReplyRequest};
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, State};
use uuid::Uuid;

/// Opt-in env flag enabling the bounded WebKit GUI mount/exception smoke probe.
/// Off by default; never activates in normal desktop sessions.
const WEBKIT_SMOKE_ENV: &str = "NOUS_WEBKIT_SMOKE";
const WEBKIT_SMOKE_TITLE_PREFIX: &str = "__NOUS_WEBKIT_SMOKE__:";
const WEBKIT_SMOKE_STDOUT_PREFIX: &str = "NOUS_WEBKIT_SMOKE_RESULT ";
const MAX_WEBKIT_SMOKE_PAYLOAD_BYTES: usize = 2048;

/// Read-only document-start probe injected ONLY when `NOUS_WEBKIT_SMOKE=1`.
/// Captures uncaught JS exceptions / unhandled rejections (including frozen
/// prototype module-evaluation crashes) and reports bounded DOM mount facts
/// once `#root` settles — zero credentials, storage, or user content.
const WEBKIT_SMOKE_PROBE_JS: &str = r#"(function () {
  var startedAt = Date.now();
  var errors = [];
  var errorCount = 0;
  var settledAt = null;
  var emitted = false;

  function clip(value, max) {
    var text = String(value == null ? '' : value).replace(/[\r\n\t]+/g, ' ').trim();
    return text.length > max ? text.slice(0, max) : text;
  }

  function recordError(kind, message) {
    errorCount += 1;
    if (errors.length < 5) {
      errors.push({ kind: clip(kind, 48), message: clip(message, 160) });
    }
  }

  window.addEventListener('error', function (ev) {
    var name = ev && ev.error && ev.error.name ? ev.error.name : 'Error';
    var msg = ev && ev.error && ev.error.message ? ev.error.message : (ev && ev.message ? ev.message : '');
    if (!msg && ev && ev.target && ev.target.tagName) {
      name = 'ResourceError';
      msg = String(ev.target.tagName) + ' ' + String(ev.target.src || ev.target.href || '');
    }
    recordError(name, msg || 'script_error');
  }, true);

  window.addEventListener('unhandledrejection', function (ev) {
    var reason = ev ? ev.reason : null;
    var name = reason && reason.name ? reason.name : 'UnhandledRejection';
    var msg = reason && reason.message ? reason.message : String(reason == null ? 'unhandledrejection' : reason);
    recordError(name, msg);
  });

  function sample() {
    var root = document.getElementById('root');
    var rootChildren = root ? root.childElementCount : 0;
    var bodyText = document.body ? String(document.body.textContent || '') : '';
    var connecting = bodyText.indexOf('Connecting to the local Nous service') !== -1;
    var serviceUnavailable = bodyText.indexOf('Nous service unavailable') !== -1;
    var errorBoundaryTriggered = bodyText.indexOf('This page could not be rendered.') !== -1;
    var workspaceReady = Boolean(document.querySelector('[aria-label="Workspace"]'));
    var agentDeskMounted = Boolean(document.querySelector('[aria-label="Agent desk"]'));
    return {
      mounted: rootChildren > 0,
      rootChildren: rootChildren,
      prototypeFrozen: Object.isFrozen(Object.prototype),
      route: String(location && location.pathname ? location.pathname : '/').slice(0, 64),
      workspaceReady: workspaceReady,
      agentDeskMounted: agentDeskMounted,
      serviceUnavailable: serviceUnavailable,
      errorBoundaryTriggered: errorBoundaryTriggered,
      errorCount: errorCount,
      errors: errors,
      elapsedMs: Date.now() - startedAt,
      connecting: connecting
    };
  }

  function emit(report) {
    if (emitted) return;
    emitted = true;
    try {
      document.title = '__NOUS_WEBKIT_SMOKE__:' + JSON.stringify({
        mounted: report.mounted,
        rootChildren: report.rootChildren,
        prototypeFrozen: report.prototypeFrozen,
        route: report.route,
        workspaceReady: report.workspaceReady,
        agentDeskMounted: report.agentDeskMounted,
        serviceUnavailable: report.serviceUnavailable,
        errorBoundaryTriggered: report.errorBoundaryTriggered,
        errorCount: report.errorCount,
        errors: report.errors,
        elapsedMs: report.elapsedMs
      });
    } catch (_err) {
      document.title = '__NOUS_WEBKIT_SMOKE__:{"mounted":false,"rootChildren":0,"errorCount":1,"errors":[{"kind":"ProbeError","message":"serialize_failed"}]}';
    }
  }

  var timer = window.setInterval(function () {
    if (emitted) {
      window.clearInterval(timer);
      return;
    }
    var now = Date.now();
    var elapsed = now - startedAt;
    var state = sample();
    if (state.mounted && !state.connecting) {
      if (settledAt === null) {
        settledAt = now;
      } else if (now - settledAt >= 400) {
        window.clearInterval(timer);
        emit(state);
        return;
      }
    } else if (!state.mounted && state.errorCount > 0 && elapsed >= 1500) {
      window.clearInterval(timer);
      emit(state);
      return;
    }
    if (elapsed >= 12000) {
      window.clearInterval(timer);
      emit(state);
    }
  }, 100);
})();"#;

/// How often the host looks for output and exits.
///
/// Polling rather than waking on the reader thread keeps the drain independent
/// of renderer state: nothing the window does can stall it.
const POLL_INTERVAL: Duration = Duration::from_millis(30);

/// Bound on waiting for owned processes to be reaped at application exit.
const SHUTDOWN_DEADLINE: Duration = Duration::from_secs(10);

/// How often the host asks the service whether a launch reached its CLI.
///
/// Far slower than [`POLL_INTERVAL`], because this one crosses a socket: the
/// output drain must stay at 30ms so a busy process is never starved, while
/// asking about readiness thirty times a second would be a self-inflicted load
/// for an event that happens once per launch. The startup deadline is 30
/// seconds, so this resolves readiness well inside it.
const READINESS_INTERVAL: Duration = Duration::from_millis(750);

struct HostState {
    host: Mutex<Host>,
    transport: Mutex<PtyTransport>,
    supervisor: Mutex<Supervisor>,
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
    let response = dispatch(
        &caller,
        &mut host,
        &request,
        &mut LocalAdmissionAuthority::default(),
        &mut *transport,
    );

    // An accepted close starts its reap deadline. The supervisor reports a
    // missed deadline; it never escalates into a kill.
    if request.operation == Operation::Close && response.status == Status::Accepted
        && let Ok(mut supervisor) = state.supervisor.lock() {
            supervisor.close_requested(&request.identity, Instant::now());
        }
    // An accepted start or resume opens the startup deadline: silence past the
    // contract ceiling is reported as startup_timeout, never escalated.
    if matches!(request.operation, Operation::Start | Operation::Resume)
        && response.status == Status::Accepted
        && let Ok(mut supervisor) = state.supervisor.lock() {
            supervisor.launch_requested(&request.identity, Instant::now());
        }
    // An accepted interrupt opens its confirmation deadline. Expiry reports
    // interrupt_unconfirmed and stops there: the host never upgrades a
    // stubborn turn into a kill on the user's behalf.
    if request.operation == Operation::Interrupt && response.status == Status::Accepted
        && let Ok(mut supervisor) = state.supervisor.lock() {
            supervisor.interrupt_requested(&request.identity, Instant::now());
        }
    response
}

/// Only fixed protocol replies, never arbitrary input or a readiness signal.
#[tauri::command]
fn host_terminal_reply(
    window: tauri::WebviewWindow,
    state: State<'_, HostState>,
    request: TerminalReplyRequest,
) -> Result<(), Refusal> {
    let caller = CallerContext {
        window_label: if local_caller(&window) {
            window.label()
        } else {
            ""
        },
    };
    let mut host = state.host.lock().map_err(|_| Refusal::HostUnavailable)?;
    let mut transport = state
        .transport
        .lock()
        .map_err(|_| Refusal::HostUnavailable)?;
    dispatch_terminal_reply(&caller, &mut host, &request, &mut *transport)
}

/// One allow-listed service read, answered with the local handoff credential.
///
/// This exists because the packaged window has no API token: it is served as
/// static assets with no development proxy, so without this its own bootstrap
/// reads answer 401 and the operator sees "service unavailable" over work that
/// is actually there.
///
/// The renderer names a path and its browser session; it never receives the
/// credential. The path is checked against the allow-list here and again by the
/// service, and only the operator window may call at all — a read is not
/// privileged in the way `start` is, but it is still the operator's data.
#[tauri::command]
fn host_api_read(
    window: tauri::WebviewWindow,
    path: String,
    session: String,
) -> Result<ApiReadReply, Refusal> {
    let caller = CallerContext {
        window_label: if local_caller(&window) {
            window.label()
        } else {
            ""
        },
    };
    if !caller.is_operator_window() {
        return Err(Refusal::UnauthorizedWindow);
    }
    let (status, body) = LocalAdmissionAuthority::default().read(&path, &session)?;
    Ok(ApiReadReply { status, body })
}

/// Initialize native scope without giving the renderer a project selector or
/// a general write proxy. The service chooses and persists the binding.
#[tauri::command]
fn host_session_bootstrap(
    window: tauri::WebviewWindow,
    acp: State<'_, std::sync::Arc<AcpRuntime>>,
    session: String,
) -> Result<ApiReadReply, Refusal> {
    if !local_caller(&window) || window.label() != nous_local_host::ipc::OPERATOR_WINDOW_LABEL {
        return Err(Refusal::UnauthorizedWindow);
    }
    let (status, body) = acp.bootstrap_session(&session)?;
    Ok(ApiReadReply { status, body })
}

/// Ask lifecycle authority for one admitted interactive execution.
///
/// This is deliberately separate from `host_control(start)`: it registers the
/// identity that makes Start meaningful but launches nothing. The command takes
/// only the durable session the renderer already holds; the fixed native call
/// has an empty body, and the service owns every execution identifier.
#[tauri::command]
fn host_session_start(
    window: tauri::WebviewWindow,
    session: String,
) -> Result<ApiReadReply, Refusal> {
    if !local_caller(&window) || window.label() != nous_local_host::ipc::OPERATOR_WINDOW_LABEL {
        return Err(Refusal::UnauthorizedWindow);
    }
    let (status, body) = LocalAdmissionAuthority::default().start_session(&session)?;
    Ok(ApiReadReply { status, body })
}

/// The service's own answer, passed through unread.
///
/// The status travels beside the body so the renderer can tell "the service
/// refused" from "the service could not be reached" — collapsing those would
/// make an authorization problem look like an outage.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ApiReadReply {
    status: u16,
    body: String,
}

/// Report the host epoch to the authorized window at startup.
///
/// Returned only to that window, and only as a stale-handle fence — it is not
/// a credential and does not substitute for the window capability check.
fn operator_window(window: &tauri::WebviewWindow) -> bool {
    local_caller(window) && window.label() == nous_local_host::ipc::OPERATOR_WINDOW_LABEL
}

#[tauri::command]
async fn acp_status(window: tauri::WebviewWindow, acp: State<'_, std::sync::Arc<AcpRuntime>>) -> Result<AcpReply, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = std::sync::Arc::clone(acp.inner());
    Ok(tauri::async_runtime::spawn_blocking(move || runtime.status()).await.unwrap_or_else(|_| AcpReply::failure("not_running")))
}

#[tauri::command]
async fn acp_open(
    window: tauri::WebviewWindow,
    acp: State<'_, std::sync::Arc<AcpRuntime>>,
    session: String,
) -> Result<AcpReply, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = std::sync::Arc::clone(acp.inner());
    Ok(tauri::async_runtime::spawn_blocking(move || runtime.open(&session))
        .await
        .unwrap_or_else(|_| AcpReply::failure("not_running")))
}

#[tauri::command]
async fn acp_prompt(
    window: tauri::WebviewWindow,
    acp: State<'_, std::sync::Arc<AcpRuntime>>,
    execution_id: String,
    text: String,
) -> Result<AcpReply, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = std::sync::Arc::clone(acp.inner());
    Ok(tauri::async_runtime::spawn_blocking(move || runtime.prompt(&execution_id, &text))
        .await
        .unwrap_or_else(|_| AcpReply::failure("not_running")))
}

#[tauri::command]
async fn acp_interrupt(
    window: tauri::WebviewWindow,
    acp: State<'_, std::sync::Arc<AcpRuntime>>,
    execution_id: String,
) -> Result<AcpReply, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = std::sync::Arc::clone(acp.inner());
    Ok(tauri::async_runtime::spawn_blocking(move || runtime.interrupt(&execution_id))
        .await
        .unwrap_or_else(|_| AcpReply::failure("not_running")))
}

#[tauri::command]
async fn acp_resume(
    window: tauri::WebviewWindow,
    acp: State<'_, std::sync::Arc<AcpRuntime>>,
    execution_id: String,
    session: Option<String>,
) -> Result<AcpReply, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = std::sync::Arc::clone(acp.inner());
    Ok(tauri::async_runtime::spawn_blocking(move || {
        runtime.resume_with_session(&execution_id, session.as_deref())
    })
    .await
    .unwrap_or_else(|_| AcpReply::failure("not_running")))
}

#[tauri::command]
async fn acp_catalog(
    window: tauri::WebviewWindow,
    acp: State<'_, std::sync::Arc<AcpRuntime>>,
) -> Result<Vec<HarnessCard>, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = std::sync::Arc::clone(acp.inner());
    Ok(tauri::async_runtime::spawn_blocking(move || runtime.catalog())
        .await
        .unwrap_or_default())
}

#[tauri::command]
async fn acp_select(
    window: tauri::WebviewWindow,
    acp: State<'_, std::sync::Arc<AcpRuntime>>,
    kind: String,
) -> Result<AcpReply, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = std::sync::Arc::clone(acp.inner());
    Ok(tauri::async_runtime::spawn_blocking(move || runtime.select(&kind))
        .await
        .unwrap_or_else(|_| AcpReply::failure("not_running")))
}

#[tauri::command]
async fn acp_models(
    window: tauri::WebviewWindow,
    acp: State<'_, std::sync::Arc<AcpRuntime>>,
) -> Result<ModelState, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = std::sync::Arc::clone(acp.inner());
    Ok(tauri::async_runtime::spawn_blocking(move || runtime.model_state())
        .await
        .unwrap_or(ModelState {
            current: "default".into(),
            options: Vec::new(),
        }))
}

#[tauri::command]
async fn acp_model(
    window: tauri::WebviewWindow,
    acp: State<'_, std::sync::Arc<AcpRuntime>>,
    model: String,
) -> Result<AcpReply, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = std::sync::Arc::clone(acp.inner());
    Ok(tauri::async_runtime::spawn_blocking(move || runtime.set_model(&model))
        .await
        .unwrap_or_else(|_| AcpReply::failure("not_running")))
}

#[tauri::command]
async fn acp_threads(
    window: tauri::WebviewWindow,
    acp: State<'_, std::sync::Arc<AcpRuntime>>,
) -> Result<Vec<ThreadSnapshot>, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = std::sync::Arc::clone(acp.inner());
    Ok(tauri::async_runtime::spawn_blocking(move || runtime.threads())
        .await
        .unwrap_or_default())
}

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

#[cfg(unix)]
fn is_runnable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .is_ok_and(|meta| meta.is_file() && (meta.permissions().mode() & 0o111) != 0)
}

#[cfg(not(unix))]
fn is_runnable(path: &Path) -> bool {
    path.is_file()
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
                if !has_acp_cli_on_path(&path_var, &is_runnable) {
                    eprintln!(
                        "nous: no coding CLI (cursor-agent, agy, claude-agent-acp, or claude) \
                         found on PATH; start will be refused"
                    );
                }
                std::path::PathBuf::new()
            }
            Err(DiscoveryError::ShimWithoutBinary) => {
                if !has_acp_cli_on_path(&path_var, &is_runnable) {
                    eprintln!(
                        "nous: a CLI shim is on PATH but its package binary is missing; \
                         start will be refused"
                    );
                }
                std::path::PathBuf::new()
            }
        }
    };

    let mut host = Host::new(epoch);
    host.authorize_window();

    let state = HostState {
        host: Mutex::new(host),
        transport: Mutex::new(PtyTransport::new(executable)),
        supervisor: Mutex::new(Supervisor::new()),
    };
    let acp = AcpRuntime::new();
    let acp_for_setup = acp.clone();

    tauri::Builder::default()
        .manage(state)
        .manage(acp)
        .setup(move |app| {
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
            let mut builder = tauri::WebviewWindowBuilder::from_config(app, config)?
                .on_navigation(move |url| allows_navigation(url, dev_url.as_ref()));
            if std::env::var(WEBKIT_SMOKE_ENV).as_deref() == Ok("1") {
                let emitted = Arc::new(AtomicBool::new(false));
                builder = builder
                    .initialization_script(WEBKIT_SMOKE_PROBE_JS)
                    .on_document_title_changed(move |_window, title| {
                        let Some(payload) = title.strip_prefix(WEBKIT_SMOKE_TITLE_PREFIX) else {
                            return;
                        };
                        if payload.len() > MAX_WEBKIT_SMOKE_PAYLOAD_BYTES
                            || payload.contains('\n')
                            || payload.contains('\r')
                        {
                            return;
                        }
                        if !emitted.swap(true, Ordering::SeqCst) {
                            println!("{WEBKIT_SMOKE_STDOUT_PREFIX}{payload}");
                            let _ = std::io::stdout().flush();
                        }
                    });
            }
            builder.build()?;

            // The drain runs on its own thread and consults nothing about the
            // window. A hidden, unfocused, or unresponsive renderer must not be
            // able to stall a reader that is applying backpressure to a CLI.
            let handle = app.handle().clone();
            acp_for_setup.bind_app(handle.clone());
            std::thread::spawn(move || observe_forever(handle));
            Ok(())
        })
        .invoke_handler(|invoke: tauri::ipc::Invoke| {
            if nous_local_host::acp::commands::is_registered(invoke.message.command()) {
                return nous_local_host::acp::commands::dispatch_invoke(invoke);
            }
            let base_handler: fn(tauri::ipc::Invoke) -> bool = tauri::generate_handler![
                host_control,
                host_epoch,
                host_terminal_reply,
                host_api_read,
                host_session_bootstrap,
                host_session_start,
                acp_status,
                acp_open,
                acp_prompt,
                acp_interrupt,
                acp_resume,
                acp_catalog,
                acp_select,
                acp_models,
                acp_model,
                acp_threads
            ];
            base_handler(invoke)
        })
        .build(tauri::generate_context!())
        .expect("failed to start the Nous desktop host")
        .run(|app, event| {
            // Application exit is the one point where a live child cannot be
            // left to the next poll: close each one and wait, bounded, for the
            // reap rather than assuming it.
            if let tauri::RunEvent::Exit = event {
                let exit_started = Instant::now();
                let state = app.state::<HostState>();
                let unreaped = match state.transport.lock() {
                    Ok(mut transport) => transport.shutdown(SHUTDOWN_DEADLINE),
                    Err(_) => Vec::new(),
                };
                if !unreaped.is_empty() {
                    eprintln!(
                        "nous: {} owned process(es) were not observed exiting within {:?}",
                        unreaped.len(),
                        SHUTDOWN_DEADLINE
                    );
                }
                let acp = app.state::<std::sync::Arc<AcpRuntime>>();
                let remaining = SHUTDOWN_DEADLINE.saturating_sub(exit_started.elapsed());
                if !acp.shutdown(remaining) {
                    eprintln!(
                        "nous: ACP child process was not observed exiting within {:?}",
                        SHUTDOWN_DEADLINE
                    );
                }
            }
        });
}

/// Drain owned processes and forward what was observed to the operator window.
///
/// Output frames and events are separate channels on purpose: a frame is
/// transport bytes for display, an event is a bounded observation. Neither is
/// written to disk, a log, or lifecycle state.
fn observe_forever(app: tauri::AppHandle) {
    let mut readiness_due = Instant::now();
    loop {
        std::thread::sleep(POLL_INTERVAL);
        let state: State<'_, HostState> = app.state();
        let mut emissions = {
            let (Ok(mut host), Ok(mut transport), Ok(mut supervisor)) = (
                state.host.lock(),
                state.transport.lock(),
                state.supervisor.lock(),
            ) else {
                // A poisoned lock means a previous operation panicked. Stop
                // observing rather than reporting over unknown state.
                return;
            };
            supervisor.poll(&mut host, &mut *transport, Instant::now())
        };

        // Ask about readiness on its own slower cadence, and only for launches
        // that are still `starting` — the only state a promotion applies to.
        // The service is asked outside the locks: a slow or unreachable
        // resolver must never stall the output drain, which is the one loop a
        // running process depends on.
        if Instant::now() >= readiness_due {
            readiness_due = Instant::now() + READINESS_INTERVAL;
            let starting: Vec<_> = match state.host.lock() {
                Ok(host) => host
                    .registry()
                    .live_identities()
                    .into_iter()
                    .filter(|id| {
                        host.registry().state_of(id)
                            == Some(nous_local_host::state::TransportState::Starting)
                    })
                    .collect(),
                Err(_) => return,
            };
            for identity in starting {
                // Only an answered `ready` promotes. A refusal, an unreachable
                // service, or "nothing observed" all leave the process exactly
                // where it was, still inside its startup deadline.
                let observed = LocalAdmissionAuthority::default()
                    .start_readiness(&identity.execution_id, &identity.session_id)
                    .unwrap_or(false);
                if !observed {
                    continue;
                }
                let (Ok(mut host), Ok(mut supervisor)) =
                    (state.host.lock(), state.supervisor.lock())
                else {
                    return;
                };
                if let Some(emission) = supervisor.readiness_observed(&mut host, &identity) {
                    emissions.push(emission);
                }
            }
        }

        for emission in emissions {
            let sent = match emission {
                Emission::Output(frame) => app.emit_to(
                    nous_local_host::ipc::OPERATOR_WINDOW_LABEL,
                    "nous://output",
                    frame,
                ),
                Emission::Event(event) => app.emit_to(
                    nous_local_host::ipc::OPERATOR_WINDOW_LABEL,
                    "nous://event",
                    event,
                ),
            };
            // A window that has gone away is not a host failure; the drain
            // continues either way.
            let _ = sent;
        }
    }
}
