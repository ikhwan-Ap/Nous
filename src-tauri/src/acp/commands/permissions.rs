//! Operator-window Tauri IPC commands for ACP permissions and policy switches.

use crate::acp::commands::operator_window;
use crate::acp::permissions::{PendingPermissionDto, PermissionPolicy};
use crate::acp::{AcpReply, AcpRuntime};
use crate::contract::Refusal;
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn acp_respond_permission(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    request_id: String,
    option_id: String,
    allow_in_thread: Option<bool>,
) -> Result<AcpReply, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    let allow = allow_in_thread.unwrap_or(false);
    Ok(
        tauri::async_runtime::spawn_blocking(move || {
            runtime.respond_permission(&request_id, &option_id, allow)
        })
        .await
        .unwrap_or_else(|_| AcpReply::failure("not_running")),
    )
}

#[tauri::command]
pub async fn acp_permission_policy(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    auto_allow_workspace: bool,
    ask_pathless_commands: bool,
    ask_all_writes: Option<bool>,
) -> Result<PermissionPolicy, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    tauri::async_runtime::spawn_blocking(move || {
        runtime
            .try_update_permission_policy(
                auto_allow_workspace,
                ask_pathless_commands,
                ask_all_writes,
            )
            .map_err(|_| Refusal::HostUnavailable)
    })
    .await
    .map_err(|_| Refusal::HostUnavailable)?
}

#[tauri::command]
pub async fn acp_pending_permissions(
    window: tauri::WebviewWindow,
    acp: State<'_, Arc<AcpRuntime>>,
    execution_id: Option<String>,
) -> Result<Vec<PendingPermissionDto>, Refusal> {
    if !operator_window(&window) {
        return Err(Refusal::UnauthorizedWindow);
    }
    let runtime = Arc::clone(acp.inner());
    Ok(tauri::async_runtime::spawn_blocking(move || {
        runtime.pending_permissions(execution_id.as_deref())
    })
    .await
    .unwrap_or_default())
}
