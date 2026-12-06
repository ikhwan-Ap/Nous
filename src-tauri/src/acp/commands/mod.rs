//! Drop-in ACP Tauri command registration hook.
//!
//! Any downstream WP that adds ACP IPC commands only needs to place a new file
//! `src-tauri/src/acp/commands/<feature>.rs` containing `#[tauri::command]`
//! handlers (`acp_*`) and call `crate::acp::commands::operator_window(&window)`
//! for the operator-window capability check.
//!
//! `src-tauri/build.rs` discovers `src/acp/commands/*.rs` automatically at
//! build time, registers the `acp_*` commands in `AppManifest` and the
//! operator capability ACL copy in `$OUT_DIR/capabilities/`, and emits
//! `$OUT_DIR/acp_commands_gen.rs` so `nous-host.rs`, `build.rs`,
//! `capabilities/operator.json`, and `acp/mod.rs` require no edits.

use crate::ipc::{allows_navigation, OPERATOR_WINDOW_LABEL};
use tauri::Manager;

/// Check that the IPC call originated from the authorized local operator window.
pub fn operator_window(window: &tauri::WebviewWindow) -> bool {
    let dev = if cfg!(feature = "custom-protocol") {
        None
    } else {
        window.config().build.dev_url.as_ref()
    };
    window.url().is_ok_and(|url| allows_navigation(&url, dev))
        && window.label() == OPERATOR_WINDOW_LABEL
}

include!(concat!(env!("OUT_DIR"), "/acp_commands_gen.rs"));
