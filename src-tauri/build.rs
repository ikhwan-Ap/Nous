//! Tauri codegen.
//!
//! `tauri::generate_context!` reads the config and asset manifest this
//! produces. Without it the macro fails with "OUT_DIR env var is not set",
//! which reads like a Cargo problem but only means the build script is absent.

fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "host_control",
        "host_epoch",
        "host_terminal_reply",
        "host_api_read",
        "host_session_bootstrap",
        // Registering a command in `invoke_handler!` is NOT enough to make it
        // callable. Tauri v2 derives an ACL permission per command from THIS
        // manifest; a command absent here is denied with "Command not found"
        // even though the handler exists. Measured on the live window: the
        // New Session button reached Rust and got exactly that refusal.
        "host_session_start",
        "acp_status",
        "acp_open",
        "acp_prompt",
        "acp_interrupt",
        "acp_resume",
        "acp_catalog",
        "acp_select",
        "acp_models",
        "acp_model",
        "acp_threads",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("Tauri build and command permissions must be valid");
}
