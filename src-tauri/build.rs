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
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("Tauri build and command permissions must be valid");
}
