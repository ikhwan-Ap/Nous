// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

// Parent `src-tauri/src/acp/mod.rs` already gates `mod tests;` under `#[cfg(test)]`;
// `#![cfg(test)]` marks this entire test module tree, and the `#[cfg(test)]` token
// above keeps `stripRustCfgTest` in the TypeScript security guards aligned.
#![cfg(test)]

mod claude_us25;
mod fallback_and_continuity;
mod fixtures;
mod grok_harness;
#[cfg(unix)]
mod handoff_capsule;
mod options_and_context;
mod permissions;
mod poison_fail_closed;
mod protocol_and_lifecycle;
mod resume_and_replay;
mod settings_and_secrets;
mod turn_timeout;
mod us18_tool_rows_caps_title;
mod us23_agy_and_queue;
mod workspace_and_discovery;

use super::*;

#[test]
fn acp_runtime_new_startup_policy_child_helper() {
    if std::env::var("NOUS_TEST_ACP_NEW_STARTUP_POLICY").ok().as_deref() != Some("1") {
        return;
    }
    let runtime = AcpRuntime::new();
    assert_eq!(
        runtime.permission_policy(),
        PermissionPolicy {
            auto_allow_workspace: false,
            ask_pathless_commands: false,
            ask_all_writes: true,
        }
    );
}
