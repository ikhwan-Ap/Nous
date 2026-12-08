//! Operator-window Tauri IPC commands for dynamic ACP `configOptions`
//! switching and K5 context attachment status inspection.

use crate::acp::commands::operator_window;
use crate::acp::context_bridge::ContextStatusDto;
use crate::acp::{AcpReply, AcpRuntime};
use crate::contract::Refusal;
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn acp_set_option(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    execution_id: String,
    config_id: String,
    value: String,
) -> Result<AcpReply, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    Ok(
        tauri::async_runtime::spawn_blocking(move || {
            runtime.set_option(&execution_id, &config_id, &value)
        })
        .await
        .unwrap_or_else(|_| AcpReply::failure("not_running")),
    )
}

#[tauri::command]
pub async fn acp_context_status(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    execution_id: Option<String>,
) -> Result<ContextStatusDto, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    tauri::async_runtime::spawn_blocking(move || {
        if runtime.is_state_poisoned() {
            return Err(Refusal::HostUnavailable);
        }
        Ok(runtime.context_status(execution_id.as_deref()))
    })
    .await
    .map_err(|_| Refusal::HostUnavailable)?
}
