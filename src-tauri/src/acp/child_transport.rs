// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! ACP child-process transport: bounded stdio framing, stderr interactive-prompt
//! tap, spawn-fingerprint drift invalidation, `ensure()`, `stop_child()`, and
//! graceful `shutdown()`.

use super::integrations::antigravity::AgyDriver;
use super::integrations::AuthChoice;
use super::permissions::{PendingPermissionEntry, PermissionResolution};
use super::process_tree::{self, reap_child};
use super::protocol::RpcError;
use super::provider_env::{build_harness_spawn_spec, ActiveSource};
use super::stderr_ring::pump_stderr;
use super::turn_watchdog::mark_all_threads_for_session_recovery_in_rt;
use super::{
    harness_cwd, AcpRuntime, BoundedLineOutcome, ReapOutcome, SpawnFingerprint, HOST_STATE_POISONED,
};
use crate::settings_store::{resolve_effective_settings, ProviderSettings};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read};
use std::process::{Command, Stdio};
#[cfg(test)]
use std::sync::atomic::Ordering;
use std::sync::{Arc, Weak};
use std::time::Duration;

/// Hard cap on a single newline-delimited ACP JSON-RPC stdout frame (2 MiB).
pub const MAX_ACP_STDOUT_LINE_BYTES: usize = 2 * 1024 * 1024;
/// Startup RPC timeout (`initialize`, `authenticate`) raised to 90 s to match T3
/// Code's `startupRequestTimeout` for slow cold starts and proxied networks (US-23 / G3).
pub const ACP_STARTUP_REQUEST_TIMEOUT: Duration = Duration::from_secs(90);

/// Returns true when an ACP `initialize` result advertises `session/resume`
/// support (`agentCapabilities.sessionCapabilities.resume`, or snake_case
/// `agent_capabilities.session_capabilities.resume`).
pub(in crate::acp) fn init_advertises_session_resume(init: &Value) -> bool {
    let caps = init
        .get("agentCapabilities")
        .or_else(|| init.get("agent_capabilities"));
    let Some(caps) = caps else {
        return false;
    };
    let resume = caps
        .pointer("/sessionCapabilities/resume")
        .or_else(|| caps.pointer("/session_capabilities/resume"));
    matches!(resume, Some(val) if !val.is_null() && val.as_bool() != Some(false))
}

/// Returns true when an ACP `initialize` result advertises `session/load`
/// support (`loadSession`, `load_session`, or `sessionCapabilities.load`).
pub(in crate::acp) fn init_advertises_load_session(init: &Value) -> bool {
    let caps = init
        .get("agentCapabilities")
        .or_else(|| init.get("agent_capabilities"));
    let Some(caps) = caps else {
        return false;
    };
    if caps.get("loadSession").and_then(Value::as_bool) == Some(true)
        || caps.get("load_session").and_then(Value::as_bool) == Some(true)
    {
        return true;
    }
    let load = caps
        .pointer("/sessionCapabilities/load")
        .or_else(|| caps.pointer("/session_capabilities/load"));
    matches!(load, Some(val) if !val.is_null() && val.as_bool() != Some(false))
}

fn append_bounded_bytes(buf: &mut Vec<u8>, chunk: &[u8], max_bytes: usize) {
    let needed = buf.len() + chunk.len();
    debug_assert!(needed <= max_bytes);
    if needed > buf.capacity() {
        let target_cap = buf
            .capacity()
            .saturating_mul(2)
            .max(needed)
            .max(8 * 1024)
            .min(max_bytes);
        buf.reserve_exact(target_cap - buf.len());
    }
    buf.extend_from_slice(chunk);
}

/// Read one newline-delimited frame from `reader` into `buf` without ever
/// growing `buf` past `max_bytes`.
///
/// Clears `buf` on entry. On `TooLarge`, stops reading immediately without
/// allocating for the overflowing remainder.
pub(in crate::acp) fn read_bounded_acp_line<R: BufRead>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    max_bytes: usize,
) -> BoundedLineOutcome {
    buf.clear();
    loop {
        let available = match reader.fill_buf() {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return BoundedLineOutcome::IoError,
        };
        if available.is_empty() {
            if buf.is_empty() {
                return BoundedLineOutcome::Eof;
            }
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
            return BoundedLineOutcome::Line;
        }
        if let Some(nl_pos) = available.iter().position(|&b| b == b'\n') {
            if buf.len().saturating_add(nl_pos) > max_bytes {
                return BoundedLineOutcome::TooLarge;
            }
            append_bounded_bytes(buf, &available[..nl_pos], max_bytes);
            reader.consume(nl_pos + 1);
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
            return BoundedLineOutcome::Line;
        }
        let chunk_len = available.len();
        if buf.len().saturating_add(chunk_len) > max_bytes {
            return BoundedLineOutcome::TooLarge;
        }
        append_bounded_bytes(buf, available, max_bytes);
        reader.consume(chunk_len);
    }
}

struct StderrTap<R> {
    inner: R,
    runtime: Weak<AcpRuntime>,
    tail: String,
}

impl<R: Read> Read for StderrTap<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let count = self.inner.read(buf)?;
        if count > 0 {
            let chunk = String::from_utf8_lossy(&buf[..count]).to_ascii_lowercase();
            self.tail.push_str(&chunk);
            if self.tail.len() > 512 {
                let mut start = self.tail.len() - 256;
                while start < self.tail.len() && !self.tail.is_char_boundary(start) {
                    start += 1;
                }
                self.tail.drain(..start);
            }
            if stderr_indicates_interactive_prompt(&self.tail)
                && let Some(runtime) = self.runtime.upgrade() {
                    runtime.check_stderr_hint(&self.tail);
                }
        }
        Ok(count)
    }
}

fn stderr_indicates_interactive_prompt(lower: &str) -> bool {
    [
        "[y/n]",
        "(y/n)",
        "(yes/no)",
        "[yes/no]",
        "approve?",
        "allow?",
        "confirm?",
        "continue?",
        "press y",
        "press enter to confirm",
        "requires approval",
        "awaiting approval",
        "waiting for confirmation",
        "interactive prompt",
    ]
    .iter()
    .any(|hint| lower.contains(hint))
}

impl AcpRuntime {
    /// Stop an already-ready child when its effective spawn configuration
    /// (e.g. `claudeApiKeyOnly`, keychain secret, `binary_path`, `launch_args`,
    /// `auth_mode`, or `use_os_keychain`) has drifted from the running process
    /// and no turn is currently running. Never interrupts an active turn.
    pub(in crate::acp) fn invalidate_stale_child_if_idle(&self) {
        if self.shared.is_poisoned() {
            return;
        }
        let (already_ready, live_fp, any_running, cwd) = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return;
            };
            let running = rt
                .threads
                .iter()
                .any(|thread| thread.status == "running" || thread.loading_session);
            (
                rt.meta.ready,
                rt.child_spawn_fingerprint.clone(),
                running,
                rt.meta.cwd.clone(),
            )
        };
        if !already_ready || any_running {
            return;
        }
        let Some(fp) = live_fp else {
            return;
        };
        let bound_project = self.bound_project_id();
        let cwd = if cwd.as_os_str().is_empty() {
            harness_cwd(&self.shared.settings_store, bound_project.as_deref())
        } else {
            cwd
        };
        let global = self.shared.settings_store.load().unwrap_or_default();
        let empty_readiness = BTreeMap::new();
        let effective_settings = resolve_effective_settings(
            &global,
            bound_project.as_deref(),
            &empty_readiness,
            |k| std::env::var(k).ok(),
        );
        let p_settings = effective_settings
            .providers
            .get(&fp.harness)
            .cloned()
            .unwrap_or_else(|| ProviderSettings::default_for(&fp.harness));
        let unchanged = self
            .resolve_provider_binary(&fp.harness, Some(&p_settings))
            .and_then(|binary| {
                build_harness_spawn_spec(
                    &fp.harness,
                    &binary,
                    &cwd,
                    &p_settings,
                    effective_settings.use_os_keychain,
                    fp.cli_signed_in,
                    self.shared.keychain.as_ref(),
                    |k| std::env::var(k).ok(),
                )
                .ok()
            })
            .is_some_and(|(spec, _)| {
                SpawnFingerprint {
                    harness: fp.harness.clone(),
                    spec_sha256: spec.spawn_fingerprint(),
                    auth_mode: p_settings.auth_mode,
                    cli_signed_in: fp.cli_signed_in,
                } == fp
            });
        if unchanged {
            return;
        }
        if let Ok(mut rt) = self.shared.lock_runtime() {
            if rt
                .threads
                .iter()
                .any(|thread| thread.status == "running" || thread.loading_session)
            {
                return;
            }
            rt.meta.ready = false;
            rt.meta.reason = None;
            rt.meta.error_code = None;
            rt.meta.error_message = None;
            rt.observed_auth.remove(&fp.harness);
        } else {
            return;
        }
        self.stop_child(Duration::from_secs(2));
    }

    pub(in crate::acp) fn clear_observed_auth(&self, harness: &str) {
        if self.shared.is_poisoned() {
            return;
        }
        if let Ok(mut rt) = self.shared.lock_runtime() {
            rt.observed_auth.remove(harness);
        }
    }

    pub(in crate::acp) fn ensure(self: &Arc<Self>) -> Result<(), RpcError> {
        self.shared
            .check_not_poisoned()
            .map_err(RpcError::reason_only)?;
        let (kind, already_ready, live_fp, any_running, cwd) = {
            let rt = self
                .shared
                .lock_runtime()
                .map_err(RpcError::reason_only)?;
            let running = rt
                .threads
                .iter()
                .any(|thread| thread.status == "running" || thread.loading_session);
            (
                rt.meta.harness.clone(),
                rt.meta.ready,
                rt.child_spawn_fingerprint.clone(),
                running,
                rt.meta.cwd.clone(),
            )
        };
        if self.with_driver(&kind, |_| ()).is_err() {
            return Err(RpcError::reason_only("harness_unsupported"));
        }
        // Synthetic test runtimes may set `meta.ready = true` without spawning
        // through `ensure()`. Preserve that fast path when no child fingerprint exists.
        if already_ready && live_fp.is_none() {
            return Ok(());
        }
        let bound_project = self.bound_project_id();
        let global = self.shared.settings_store.load().unwrap_or_default();
        let empty_readiness = BTreeMap::new();
        let effective_settings = resolve_effective_settings(
            &global,
            bound_project.as_deref(),
            &empty_readiness,
            |k| std::env::var(k).ok(),
        );
        let p_settings = effective_settings
            .providers
            .get(&kind)
            .cloned()
            .unwrap_or_else(|| ProviderSettings::default_for(&kind));
        let cwd = if cwd.as_os_str().is_empty() {
            harness_cwd(&self.shared.settings_store, bound_project.as_deref())
        } else {
            cwd
        };
        if already_ready
            && let Some(fp) = live_fp {
                let binary = match self.resolve_provider_binary(&kind, Some(&p_settings)) {
                    Some(bin) => bin,
                    None => {
                        if any_running {
                            return Err(RpcError::reason_only("busy"));
                        }
                        self.fail("harness_missing");
                        return Err(RpcError::reason_only("harness_missing"));
                    }
                };
                let probe_spec = build_harness_spawn_spec(
                    &kind,
                    &binary,
                    &cwd,
                    &p_settings,
                    effective_settings.use_os_keychain,
                    fp.cli_signed_in,
                    self.shared.keychain.as_ref(),
                    |k| std::env::var(k).ok(),
                );
                match probe_spec {
                    Ok((spec, _)) => {
                        let next_fp = SpawnFingerprint {
                            harness: kind.clone(),
                            spec_sha256: spec.spawn_fingerprint(),
                            auth_mode: p_settings.auth_mode,
                            cli_signed_in: fp.cli_signed_in,
                        };
                        if next_fp == fp {
                            return Ok(());
                        }
                        if any_running {
                            // Never kill a running turn mid-flight, and never open a new
                            // session on a child whose launch policy has drifted.
                            return Err(RpcError::reason_only("busy"));
                        }
                    }
                    Err(err) => {
                        if any_running {
                            return Err(RpcError::reason_only("busy"));
                        }
                        self.fail(&err);
                        return Err(RpcError::reason_only(err));
                    }
                }
            }
        let binary = self
            .resolve_provider_binary(&kind, Some(&p_settings))
            .ok_or_else(|| RpcError::reason_only("harness_missing"))?;
        self.stop_child(Duration::from_secs(2));
        let cli_signed_in = self.probe_native_cli_signed_in(&kind, Some(&binary));
        let (spawn_spec, effective_cred) = build_harness_spawn_spec(
            &kind,
            &binary,
            &cwd,
            &p_settings,
            effective_settings.use_os_keychain,
            cli_signed_in,
            self.shared.keychain.as_ref(),
            |k| std::env::var(k).ok(),
        )
        .map_err(RpcError::reason_only)?;
        let spawn_fp = SpawnFingerprint {
            harness: kind.clone(),
            spec_sha256: spawn_spec.spawn_fingerprint(),
            auth_mode: p_settings.auth_mode,
            cli_signed_in,
        };
        let mut command = Command::new(&spawn_spec.program);
        spawn_spec.apply_to_command(&mut command);
        process_tree::configure_process_group(&mut command);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command
            .spawn()
            .map_err(|_| RpcError::reason_only("harness_missing"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| RpcError::reason_only("harness_missing"))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| RpcError::reason_only("harness_missing"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| RpcError::reason_only("harness_missing"))?;
        if let Ok(mut ring) = self.shared.stderr.lock() {
            ring.clear();
        }
        let stderr_ring = Arc::clone(&self.shared.stderr);
        let tap = StderrTap {
            inner: stderr,
            runtime: Arc::downgrade(self),
            tail: String::new(),
        };
        std::thread::spawn(move || pump_stderr(tap, stderr_ring));
        let generation = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                let mut child = Some(child);
                let _ = reap_child(&mut child, Duration::from_secs(1));
                return Err(RpcError::reason_only(HOST_STATE_POISONED));
            };
            rt.child = Some(child);
            rt.meta.harness = kind.clone();
            rt.meta.cwd = cwd;
            rt.meta.reason = None;
            rt.meta.error_code = None;
            rt.meta.error_message = None;
            rt.agent_supports_session_resume = false;
            rt.agent_supports_load_session = false;
            rt.generation = rt.generation.saturating_add(1);
            rt.generation
        };
        {
            let Ok(mut stdin_guard) = self.shared.lock_stdin() else {
                self.stop_child(Duration::from_secs(1));
                return Err(RpcError::reason_only(HOST_STATE_POISONED));
            };
            *stdin_guard = Some(stdin);
        }
        let reader_runtime = Arc::clone(self);
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line_buf = Vec::new();
            let mut frame_too_large = false;
            loop {
                if reader_runtime.shared.is_poisoned() {
                    break;
                }
                let outcome =
                    read_bounded_acp_line(&mut reader, &mut line_buf, MAX_ACP_STDOUT_LINE_BYTES);
                #[cfg(test)]
                reader_runtime
                    .shared
                    .max_stdout_buf_cap_for_test
                    .fetch_max(line_buf.capacity(), Ordering::Relaxed);
                match outcome {
                    BoundedLineOutcome::Line => {
                        let Ok(line) = std::str::from_utf8(&line_buf) else {
                            break;
                        };
                        if !reader_runtime.on_line_for_generation(line, generation) {
                            break;
                        }
                        if line_buf.capacity() > 64 * 1024 {
                            line_buf = Vec::new();
                        }
                    }
                    BoundedLineOutcome::Eof | BoundedLineOutcome::IoError => break,
                    BoundedLineOutcome::TooLarge => {
                        frame_too_large = true;
                        break;
                    }
                }
            }
            drop(line_buf);
            drop(reader);
            if frame_too_large {
                let mut child = {
                    let Ok(mut rt) = reader_runtime.shared.lock_runtime() else {
                        return;
                    };
                    if rt.generation != generation {
                        return;
                    }
                    rt.generation = rt.generation.saturating_add(1);
                    rt.meta.ready = false;
                    rt.meta.reason = Some("protocol_frame_too_large".into());
                    rt.meta.error_code = None;
                    rt.meta.error_message = None;
                    mark_all_threads_for_session_recovery_in_rt(&mut rt);
                    rt.child.take()
                };
                let _ = reap_child(&mut child, Duration::from_secs(1));
                let _ = reader_runtime.stop_child(Duration::from_secs(1));
                return;
            }
            let Ok(mut rt) = reader_runtime.shared.lock_runtime() else {
                return;
            };
            if rt.generation != generation {
                return;
            }
            rt.meta.ready = false;
            rt.meta.reason = Some("harness_exited".into());
            rt.meta.error_code = None;
            rt.meta.error_message = None;
            rt.pending.clear();
            mark_all_threads_for_session_recovery_in_rt(&mut rt);
        });
        let init = self
            .request(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientCapabilities": {},
                    "clientInfo": { "name": "nous-desktop", "version": "0.1.0" },
                }),
                ACP_STARTUP_REQUEST_TIMEOUT,
            )
            .map_err(|err| {
                if err.reason == HOST_STATE_POISONED {
                    return err;
                }
                let mapped = match self.shared.lock_runtime() {
                    Ok(rt) if rt.meta.reason.as_deref() == Some("protocol_frame_too_large") => {
                        return RpcError::reason_only("protocol_frame_too_large");
                    }
                    Ok(_) => err,
                    Err(reason) => return RpcError::reason_only(reason),
                };
                self.fail_with_rpc(&mapped);
                mapped
            })?;
        let supports_resume = init_advertises_session_resume(&init);
        let supports_load = init_advertises_load_session(&init);
        let methods = init
            .get("authMethods")
            .and_then(|value| value.as_array())
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.get("id").and_then(|id| id.as_str()).map(str::to_string))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let api_key_present = effective_cred.has_secret();
        let auth_choice = if kind == "agy" && !self.has_driver_override(&kind) {
            AgyDriver.choose_auth_with_mode(&methods, api_key_present, p_settings.auth_mode)
        } else {
            self.with_driver(&kind, |driver| driver.choose_auth(&methods, api_key_present))
                .map_err(RpcError::reason_only)?
        };
        let mut resolved_source = effective_cred.active_source;
        match auth_choice {
            AuthChoice::Use(method_id) => {
                if let Err(err) = self.request(
                    "authenticate",
                    json!({ "methodId": method_id }),
                    ACP_STARTUP_REQUEST_TIMEOUT,
                ) {
                    if err.reason == HOST_STATE_POISONED {
                        return Err(err);
                    }
                    let Ok(rt) = self.shared.lock_runtime() else {
                        return Err(RpcError::reason_only(HOST_STATE_POISONED));
                    };
                    if rt.meta.reason.as_deref() == Some("protocol_frame_too_large") {
                        return Err(RpcError::reason_only("protocol_frame_too_large"));
                    }
                    drop(rt);
                    // G3: Only map `-32000`, `-32603 "No browser is available here"`, or
                    // explicit auth data reasons to `auth_required`. Other `authenticate`
                    // errors (e.g. timeouts or internal MCP/config errors) surface honestly
                    // instead of blaming sign-in.
                    self.fail_with_rpc(&err);
                    return Err(err);
                }
                if resolved_source == ActiveSource::None {
                    resolved_source = ActiveSource::CliLogin;
                }
            }
            AuthChoice::Skip => {}
            AuthChoice::Required => {
                self.fail("auth_required");
                return Err(RpcError::reason_only("auth_required"));
            }
        }
        let mut rt = self
            .shared
            .lock_runtime()
            .map_err(RpcError::reason_only)?;
        rt.active_source = resolved_source;
        if rt.generation != generation {
            let reason = rt
                .meta
                .reason
                .clone()
                .unwrap_or_else(|| "harness_exited".into());
            return Err(RpcError::reason_only(reason));
        }
        rt.agent_supports_session_resume = supports_resume;
        rt.agent_supports_load_session = supports_load;
        rt.child_spawn_fingerprint = Some(spawn_fp);
        rt.observed_auth.insert(kind.clone(), true);
        rt.meta.ready = true;
        Ok(())
    }

    pub fn shutdown(&self, deadline: Duration) -> bool {
        let mut poisoned = false;
        if let Ok(mut rt) = self.shared.lock_runtime() {
            rt.meta.ready = false;
            rt.meta.reason = None;
            rt.meta.error_code = None;
            rt.meta.error_message = None;
        } else {
            poisoned = true;
        }
        let reaped_ok = !matches!(self.stop_child(deadline), ReapOutcome::TimedOut);
        !poisoned && !self.shared.is_poisoned() && reaped_ok
    }

    pub fn stderr_excerpt(&self) -> String {
        if self.shared.is_poisoned() {
            return String::new();
        }
        self.shared
            .stderr
            .lock()
            .map(|ring| ring.to_sanitized_string())
            .unwrap_or_default()
    }

    pub(in crate::acp) fn stop_child(&self, deadline: Duration) -> ReapOutcome {
        let mut child = if let Ok(mut rt) = self.shared.lock_runtime() {
            if rt.child.is_some() {
                mark_all_threads_for_session_recovery_in_rt(&mut rt);
            }
            rt.generation = rt.generation.saturating_add(1);
            rt.pending.clear();
            rt.grok_watchdogs.clear();
            rt.child_spawn_fingerprint = None;
            rt.agent_supports_session_resume = false;
            rt.agent_supports_load_session = false;
            rt.child.take()
        } else {
            None
        };
        let aborted_entries: Vec<PendingPermissionEntry> =
            if let Ok(mut policy_state) = self.shared.lock_policy() {
                policy_state.thread_grants.clear_all();
                policy_state
                    .pending_permissions
                    .drain()
                    .map(|(_, entry)| entry)
                    .collect()
            } else {
                Vec::new()
            };
        for entry in aborted_entries {
            let _ = entry.sender.send(PermissionResolution::Aborted);
        }
        if let Ok(mut stdin) = self.shared.lock_stdin() {
            *stdin = None;
        }
        reap_child(&mut child, deadline)
    }

    pub(in crate::acp) fn check_stderr_hint(self: &Arc<Self>, excerpt_lower: &str) {
        if !stderr_indicates_interactive_prompt(excerpt_lower) {
            return;
        }
        let target = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return;
            };
            rt.threads
                .iter()
                .rev()
                .find(|thread| thread.harness == "grok-build" && thread.status == "running")
                .map(|thread| (thread.execution_id.clone(), thread.acp_session_id.clone()))
        };
        if let Some((execution_id, acp_session_id)) = target {
            self.arm_grok_watchdog(&execution_id, &acp_session_id);
        }
    }
}
