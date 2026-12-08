// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Unit tests for US-25 runtime timeout dispatch (`session_load_timeout_for`,
//! `session_new_timeout_for`) and JSON-RPC auth error classification
//! (`startupFailureReason` / `-32000`).

use super::*;
use crate::acp::protocol::classify_jsonrpc_error;

#[test]
fn runtime_timeout_for_honors_per_harness_driver_defaults_when_override_is_zero() {
    let dir = tempfile::tempdir().expect("tempdir");
    let runtime = AcpRuntime::with_stores(
        SettingsStore::new(dir.path().join("settings.json")),
        ThreadIndexStore::new(dir.path().join("index.json")),
        Arc::new(InMemoryKeychain::new()),
    );

    assert_eq!(
        runtime.shared.lock_runtime().expect("rt").session_load_timeout,
        Duration::ZERO
    );
    assert_eq!(
        runtime.session_load_timeout_for("claude-code"),
        Duration::from_secs(180)
    );
    assert_eq!(
        runtime.session_new_timeout_for("claude-code"),
        Duration::from_secs(60)
    );
    for kind in ["cursor-agent", "agy", "grok-build"] {
        assert_eq!(
            runtime.session_load_timeout_for(kind),
            Duration::from_secs(30),
            "expected 30s session_load_timeout_for({kind})"
        );
        assert_eq!(
            runtime.session_new_timeout_for(kind),
            Duration::from_secs(30),
            "expected 30s session_new_timeout_for({kind})"
        );
    }

    // Non-zero test override still takes precedence for session_load_timeout_for.
    runtime.shared.lock_runtime().expect("rt").session_load_timeout = Duration::from_millis(75);
    assert_eq!(
        runtime.session_load_timeout_for("claude-code"),
        Duration::from_millis(75)
    );
    assert_eq!(
        runtime.session_load_timeout_for("cursor-agent"),
        Duration::from_millis(75)
    );
}

#[test]
fn classify_jsonrpc_error_handles_startup_failure_reasons_and_preserves_non_auth_errors() {
    // All three claude-agent-acp `startupFailureReason` codes map to `auth_required`
    // even when the error message has no English auth keywords.
    for startup_reason in [
        "gateway_signin_required",
        "org_pin_mismatch",
        "org_config_refused",
    ] {
        let err = json!({
            "code": -32000,
            "message": "Policy check failed",
            "data": { "startupFailureReason": startup_reason }
        });
        assert_eq!(
            classify_jsonrpc_error(&err),
            "auth_required",
            "startupFailureReason={startup_reason} must map to auth_required"
        );
    }

    // Standard claude-agent-acp auth errors:
    assert_eq!(
        classify_jsonrpc_error(&json!({
            "code": -32000,
            "message": "Authentication required"
        })),
        "auth_required"
    );
    assert_eq!(
        classify_jsonrpc_error(&json!({
            "code": -32000,
            "message": "Sign in with an API key or a Console account to use this integration."
        })),
        "auth_required"
    );
    assert_eq!(
        classify_jsonrpc_error(&json!({
            "code": -32000,
            "message": "This integration does not support using claude.ai subscriptions.",
            "data": { "reason": "claude_subscription_not_supported" }
        })),
        "auth_required"
    );

    // Non-auth -32000 (e.g. missing session on session/load) stays `harness_refused`.
    assert_eq!(
        classify_jsonrpc_error(&json!({
            "code": -32000,
            "message": "no such session"
        })),
        "harness_refused"
    );

    // Grok watchdog sentinel stays intact.
    assert_eq!(
        classify_jsonrpc_error(&json!({
            "code": -32000,
            "message": "grok_not_honoring_permissions"
        })),
        "grok_not_honoring_permissions"
    );
}
