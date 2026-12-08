//! The Nous desktop host.
//!
//! Wires the ACP desktop runtime and local loopback read/bootstrap commands to
//! the operator Tauri webview window.

use nous_local_host::acp::{AcpReply, AcpRuntime, HarnessCard, ModelState, ThreadSnapshot};
use nous_local_host::contract::Refusal;
use nous_local_host::endpoint::LocalAdmissionAuthority;
use nous_local_host::ipc::{allows_navigation, CallerContext};
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{Manager, State};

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

/// Bound on waiting for the ACP child process to be reaped at application exit.
const SHUTDOWN_DEADLINE: Duration = Duration::from_secs(10);

fn local_caller(window: &tauri::WebviewWindow) -> bool {
    let dev = if cfg!(feature = "custom-protocol") {
        None
    } else {
        window.config().build.dev_url.as_ref()
    };
    window.url().is_ok_and(|url| allows_navigation(&url, dev))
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

fn main() {
    let acp = AcpRuntime::new();
    let acp_for_setup = acp.clone();

    tauri::Builder::default()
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

            let handle = app.handle().clone();
            acp_for_setup.bind_app(handle);
            Ok(())
        })
        .invoke_handler(|invoke: tauri::ipc::Invoke| {
            if nous_local_host::acp::commands::is_registered(invoke.message.command()) {
                return nous_local_host::acp::commands::dispatch_invoke(invoke);
            }
            let base_handler: fn(tauri::ipc::Invoke) -> bool = tauri::generate_handler![
                host_api_read,
                host_session_bootstrap,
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
            if let tauri::RunEvent::Exit = event {
                let acp = app.state::<std::sync::Arc<AcpRuntime>>();
                if !acp.shutdown(SHUTDOWN_DEADLINE) {
                    eprintln!(
                        "nous: ACP child process was not observed exiting within {:?}",
                        SHUTDOWN_DEADLINE
                    );
                }
            }
        });
}
