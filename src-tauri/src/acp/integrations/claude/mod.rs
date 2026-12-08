// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Claude (`claude-agent-acp`) ACP harness driver (US-25 Phase 1).
//!
//! Runs the official `@agentclientprotocol/claude-agent-acp` adapter over ACP v1
//! stdio. Defaults to the user's own Claude Code CLI login (without
//! `--hide-claude-auth`); when `claudeApiKeyOnly` is enabled in provider
//! settings, spawns with `["--hide-claude-auth"]`.

use super::super::protocol::clip;
use super::super::provider_env::HarnessPolicy;
use super::super::{reap_child, ConfigOptionDto, ModelChoice};
use super::{AuthChoice, HarnessDriver, PostCreateSessionOutcome};
use crate::settings_store::ProviderSettings;
use serde_json::{json, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

pub(crate) struct ClaudeDriver;

/// Issue #1721: long Claude session replays over `session/load` can take 100–170 s.
pub(crate) const CLAUDE_SESSION_LOAD_TIMEOUT: Duration = Duration::from_secs(180);
/// `session/new` starts the underlying Claude Code SDK query and account check.
pub(crate) const CLAUDE_SESSION_NEW_TIMEOUT: Duration = Duration::from_secs(90);
pub(crate) const HIDE_CLAUDE_AUTH_ARG: &str = "--hide-claude-auth";
pub(crate) const CLAUDE_CODE_EXECUTABLE_ENV: &str = "CLAUDE_CODE_EXECUTABLE";
pub(crate) const CLAUDE_AGENT_ACP_PROTOCOL_ENV: &str = "CLAUDE_AGENT_ACP_PROTOCOL";
pub(crate) const CLAUDE_AGENT_ACP_PROTOCOL_V1: &str = "v1";

const STATUS_READ_LIMIT: usize = 4_096;
const STATUS_TIMEOUT: Duration = Duration::from_secs(4);
const MAX_PATH_ENTRIES: usize = 128;

const CLAUDE_PACKAGE_EXECUTABLE_SUFFIX: &str =
    "\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe";

const WINDOWS_PACKAGE_ENTRY_CANDIDATES: &[&[&str]] = &[
    &[
        "node_modules",
        "@anthropic-ai",
        "claude-code",
        "bin",
        "claude.exe",
    ],
    &["node_modules", "@anthropic-ai", "claude-code", "cli.js"],
    &[
        "..",
        "Packages",
        "Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe",
        "claude.exe",
    ],
];

/// Returns `true` when `path` ends with a Windows launcher script extension
/// (`.cmd`, `.bat`, `.ps1`) that the Claude Agent SDK cannot spawn directly
/// without a shell.
pub(crate) fn is_windows_claude_launcher_shim(path: &Path) -> bool {
    let raw = path.to_string_lossy();
    is_windows_shim_str(&raw)
}

fn is_windows_shim_str(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower.ends_with(".cmd") || lower.ends_with(".bat") || lower.ends_with(".ps1")
}

fn join_platform_path(base: &str, segments: &[&str], use_backslash: bool) -> String {
    let sep = if use_backslash { '\\' } else { '/' };
    let mut parts: Vec<&str> = Vec::new();
    let trimmed = base.trim_end_matches(['/', '\\']);
    let mut prefix = String::new();
    let rest = if use_backslash && trimmed.len() >= 2 && trimmed.as_bytes()[1] == b':' {
        prefix.push_str(&trimmed[..2]);
        trimmed[2..].trim_start_matches(['/', '\\'])
    } else if !use_backslash && trimmed.starts_with('/') {
        prefix.push('/');
        trimmed.trim_start_matches('/')
    } else {
        trimmed
    };
    for part in rest.split(['/', '\\']) {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            if !parts.is_empty() {
                parts.pop();
            }
        } else {
            parts.push(part);
        }
    }
    for seg in segments {
        for part in seg.split(['/', '\\']) {
            if part.is_empty() || part == "." {
                continue;
            }
            if part == ".." {
                if !parts.is_empty() {
                    parts.pop();
                }
            } else {
                parts.push(part);
            }
        }
    }
    if prefix.is_empty() {
        parts.join(&sep.to_string())
    } else if prefix == "/" {
        format!("/{}", parts.join("/"))
    } else if parts.is_empty() {
        format!("{prefix}{sep}")
    } else {
        format!("{prefix}{sep}{}", parts.join(&sep.to_string()))
    }
}

fn dirname_str(path: &str) -> Option<&str> {
    let trimmed = path.trim_end_matches(['/', '\\']);
    let idx = trimmed.rfind(['/', '\\'])?;
    if idx == 0 {
        Some(&trimmed[..1])
    } else {
        Some(&trimmed[..idx])
    }
}

/// Extract pnpm's Windows global launcher target line:
/// `@"%~dp0\..\global\v11\<hash>\node_modules\@anthropic-ai\claude-code\bin\claude.exe"  %*`
fn parse_pnpm_launcher_target(shim_path: &str, contents: &str) -> Option<String> {
    let shim_dir = dirname_str(shim_path)?;
    for raw_line in contents.lines() {
        let line = raw_line.trim_end_matches('\r');
        let Some(rest) = line.strip_prefix("@\"%~dp0\\") else {
            continue;
        };
        let Some(quote_end) = rest.find('"') else {
            continue;
        };
        let target = &rest[..quote_end];
        if target.is_empty() || target.contains('%') {
            continue;
        }
        let trailing = rest[quote_end + 1..].trim_matches([' ', '\t']);
        if trailing != "%*" {
            continue;
        }
        let joined = join_platform_path(shim_dir, &[target], true);
        if joined
            .to_ascii_lowercase()
            .ends_with(CLAUDE_PACKAGE_EXECUTABLE_SUFFIX)
        {
            return Some(joined);
        }
    }
    None
}

/// Unwrap a Windows `.cmd`/`.bat`/`.ps1` Claude shim to the underlying real
/// executable (`claude.exe` or `cli.js`), mirroring T3 Code's `ClaudeExecutable.ts`.
/// Returns `None` if `shim_path` is a shim whose real target cannot be found
/// (never returns a launcher script itself).
pub(crate) fn unwrap_windows_claude_shim_with(
    shim_path: &str,
    exists: &dyn Fn(&Path) -> bool,
    read_text: &dyn Fn(&Path) -> Option<String>,
) -> Option<PathBuf> {
    let trimmed = shim_path.trim();
    if trimmed.is_empty() {
        return None;
    }
    if !is_windows_shim_str(trimmed) {
        let p = PathBuf::from(trimmed);
        return exists(&p).then_some(p);
    }
    let use_backslash = trimmed.contains('\\');
    let shim_dir = dirname_str(trimmed)?;
    let mut search_bases = vec![shim_dir];
    if let Some(parent_dir) = dirname_str(shim_dir)
        && parent_dir != shim_dir {
            search_bases.push(parent_dir);
        }
    for base in &search_bases {
        for entry_segments in WINDOWS_PACKAGE_ENTRY_CANDIDATES {
            let candidate_str = join_platform_path(base, entry_segments, use_backslash);
            let candidate = PathBuf::from(&candidate_str);
            if exists(&candidate) {
                return Some(candidate);
            }
        }
    }
    if let Some(contents) = read_text(Path::new(trimmed))
        && let Some(target_str) = parse_pnpm_launcher_target(trimmed, &contents) {
            let target = PathBuf::from(&target_str);
            if exists(&target) {
                return Some(target);
            }
        }
    None
}

fn resolve_npm_claude_from_path(
    path_var: &str,
    exists: &dyn Fn(&Path) -> bool,
) -> Option<PathBuf> {
    let separator = if cfg!(windows) { ';' } else { ':' };
    let shims: &[&str] = if cfg!(windows) {
        &["claude.cmd", "claude.ps1", "claude"]
    } else {
        &["claude"]
    };
    let bin_name = if cfg!(windows) { "claude.exe" } else { "claude" };
    for entry in path_var.split(separator).take(MAX_PATH_ENTRIES) {
        let entry = entry.trim();
        if entry.is_empty() {
            continue;
        }
        let dir = Path::new(entry);
        if !shims.iter().any(|s| exists(&dir.join(s))) {
            continue;
        }
        let parent = dir
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| dir.to_path_buf());
        for base in [dir.to_path_buf(), parent] {
            let candidate = base
                .join("node_modules")
                .join("@anthropic-ai")
                .join("claude-code")
                .join("bin")
                .join(bin_name);
            if exists(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

/// Resolve the real `claude` CLI executable for `CLAUDE_CODE_EXECUTABLE` and
/// `claude auth status --json`.
///
/// Resolution order:
/// 1. Non-empty `CLAUDE_CODE_EXECUTABLE` env override (unwrapping Windows shims).
/// 2. npm global/local `node_modules/@anthropic-ai/claude-code/bin/claude[.exe]` behind a `PATH` shim.
/// 3. Direct native `claude` / `claude.exe` on `PATH`, or unwrapped Windows `.cmd`/`.bat`/`.ps1` shims.
///
/// Never returns a Windows `.cmd`/`.bat`/`.ps1` launcher shim.
pub(crate) fn resolve_claude_executable_with<F>(
    mut env_lookup: F,
    exists: &dyn Fn(&Path) -> bool,
    read_text: &dyn Fn(&Path) -> Option<String>,
) -> Option<PathBuf>
where
    F: FnMut(&str) -> Option<String>,
{
    if let Some(explicit) = env_lookup(CLAUDE_CODE_EXECUTABLE_ENV) {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() && !trimmed.contains('\0')
            && let Some(resolved) = unwrap_windows_claude_shim_with(trimmed, exists, read_text) {
                return Some(resolved);
            }
    }

    let path_var = env_lookup("PATH").unwrap_or_default();
    if path_var.trim().is_empty() {
        return None;
    }

    if let Some(found) = resolve_npm_claude_from_path(&path_var, exists)
        && !is_windows_claude_launcher_shim(&found) {
            return Some(found);
        }

    let separator = if cfg!(windows) { ';' } else { ':' };
    for entry in path_var.split(separator).take(MAX_PATH_ENTRIES) {
        let dir_str = entry.trim();
        if dir_str.is_empty() {
            continue;
        }
        let dir = Path::new(dir_str);
        if cfg!(windows) {
            let native = dir.join("claude.exe");
            if exists(&native) {
                return Some(native);
            }
            for shim_name in ["claude.cmd", "claude.bat", "claude.ps1"] {
                let shim_path = dir.join(shim_name);
                if exists(&shim_path)
                    && let Some(unwrapped) = unwrap_windows_claude_shim_with(
                        &shim_path.to_string_lossy(),
                        exists,
                        read_text,
                    ) {
                        return Some(unwrapped);
                    }
            }
        } else {
            let native = dir.join("claude");
            if exists(&native) && !is_windows_claude_launcher_shim(&native) {
                return Some(native);
            }
        }
    }
    None
}

pub(crate) fn resolve_claude_executable<F>(env_lookup: F) -> Option<PathBuf>
where
    F: FnMut(&str) -> Option<String>,
{
    resolve_claude_executable_with(
        env_lookup,
        &|path| path.is_file(),
        &|path| std::fs::read_to_string(path).ok(),
    )
}

pub(crate) fn is_forbidden_claude_mode(mode_id: &str) -> bool {
    let lower = mode_id.trim().to_ascii_lowercase();
    lower == "bypasspermissions"
        || lower == "bypass_permissions"
        || lower == "bypass-permissions"
        || lower.contains("bypass")
}

pub(crate) fn claude_model_id_ok(value: &str) -> bool {
    let bytes = value.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 120
        && !value.starts_with('-')
        && !value.contains("--")
        && bytes.iter().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(
                    byte,
                    b'.' | b'_' | b'-' | b':' | b'/' | b'[' | b']' | b'=' | b',' | b'@'
                )
        })
}

pub(crate) fn claude_model_from_env() -> String {
    let configured = std::env::var("NOUS_CLAUDE_MODEL").unwrap_or_default();
    let trimmed = configured.trim();
    if claude_model_id_ok(trimmed) {
        trimmed.to_string()
    } else {
        String::new()
    }
}

pub(crate) fn accept_claude_model(chosen: &str, advertised: &[ModelChoice]) -> bool {
    if chosen.is_empty() || chosen == "default" {
        return true;
    }
    claude_model_id_ok(chosen)
        && (advertised.is_empty() || advertised.iter().any(|item| item.id == chosen))
}

pub(crate) fn read_claude_models(created: &Value) -> Vec<ModelChoice> {
    let mut out: Vec<ModelChoice> = Vec::new();
    let listed = created
        .pointer("/models/availableModels")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    for item in listed.iter().take(32) {
        let Some(id) = item
            .get("modelId")
            .or_else(|| item.get("id"))
            .and_then(Value::as_str)
            .map(str::trim)
        else {
            continue;
        };
        if !claude_model_id_ok(id) || out.iter().any(|choice| choice.id == id) {
            continue;
        }
        let label = item
            .get("name")
            .or_else(|| item.get("label"))
            .and_then(Value::as_str)
            .unwrap_or(id);
        out.push(ModelChoice {
            id: id.to_string(),
            label: clip(label, 80),
        });
    }
    if !out.is_empty() {
        return out;
    }
    for option in super::super::parse_session_config_options(created) {
        if option.id != "model" && option.category != "model" {
            continue;
        }
        for choice in option.options.into_iter().take(32) {
            if claude_model_id_ok(&choice.id) && !out.iter().any(|item| item.id == choice.id) {
                out.push(ModelChoice {
                    id: choice.id,
                    label: choice.label,
                });
            }
        }
    }
    out
}

fn read_bounded_stream<R: Read>(mut reader: R, limit: usize) -> String {
    let mut buf = vec![0u8; limit];
    let mut total = 0usize;
    while total < limit {
        match reader.read(&mut buf[total..]) {
            Ok(0) => break,
            Ok(n) => total += n,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    buf.truncate(total);
    String::from_utf8_lossy(&buf).into_owned()
}

fn wait_for_exit(child: &mut Option<Child>, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        let Some(live) = child.as_mut() else {
            return false;
        };
        match live.try_wait() {
            Ok(Some(_)) => {
                let _ = child.take();
                return true;
            }
            Ok(None) if Instant::now() >= deadline => {
                let _ = reap_child(child, Duration::from_millis(200));
                return false;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(_) => {
                let _ = reap_child(child, Duration::from_millis(200));
                return false;
            }
        }
    }
}

/// Parse `loggedIn` boolean from `claude auth status --json` output without
/// retaining any account email, organization, or token details.
fn parse_claude_auth_status_json(stdout: &str) -> Option<bool> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
        return value.get("loggedIn").and_then(Value::as_bool);
    }
    // Tolerate a non-JSON prefix/suffix line around a single JSON object.
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    if end <= start {
        return None;
    }
    serde_json::from_str::<Value>(&trimmed[start..=end])
        .ok()
        .and_then(|value| value.get("loggedIn").and_then(Value::as_bool))
}

impl ClaudeDriver {
    /// Non-mutating login readiness probe: runs `<claude> auth status --json`
    /// with a bounded timeout and parses only the boolean `loggedIn` field.
    /// Raw stdout/stderr bytes are cleared and dropped before returning.
    pub(crate) fn check_signed_in_for_claude_bin(
        &self,
        claude_bin: &Path,
        timeout: Duration,
    ) -> Option<bool> {
        if !claude_bin.is_file() || is_windows_claude_launcher_shim(claude_bin) {
            return None;
        }
        let Ok(mut child) = Command::new(claude_bin)
            .args(["auth", "status", "--json"])
            .env_remove("ANTHROPIC_API_KEY")
            .env_remove("ANTHROPIC_AUTH_TOKEN")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
        else {
            return None;
        };
        let stdout_task = child
            .stdout
            .take()
            .map(|pipe| std::thread::spawn(move || read_bounded_stream(pipe, STATUS_READ_LIMIT)));
        let stderr_task = child
            .stderr
            .take()
            .map(|pipe| std::thread::spawn(move || read_bounded_stream(pipe, STATUS_READ_LIMIT)));
        let mut slot = Some(child);
        let exited = wait_for_exit(&mut slot, timeout);
        if !exited {
            drop(stdout_task);
            drop(stderr_task);
            return None;
        }
        let mut stdout = stdout_task
            .and_then(|handle| handle.join().ok())
            .unwrap_or_default();
        let mut stderr = stderr_task
            .and_then(|handle| handle.join().ok())
            .unwrap_or_default();
        let verdict = parse_claude_auth_status_json(&stdout);
        stdout.clear();
        stderr.clear();
        drop(stdout);
        drop(stderr);
        verdict
    }
}

fn remember_option_value(options: &mut [ConfigOptionDto], id_or_cat: &str, value: &str) {
    for option in options.iter_mut() {
        if option.id == id_or_cat || option.category == id_or_cat {
            option.current_value = Some(value.to_string());
        }
    }
}

fn safe_fallback_mode_id(options: &[ConfigOptionDto]) -> String {
    if let Some(mode_opt) = options
        .iter()
        .find(|opt| opt.id == "mode" || opt.category == "mode")
    {
        if mode_opt
            .options
            .iter()
            .any(|choice| choice.id == "default" && !is_forbidden_claude_mode(&choice.id))
        {
            return "default".to_string();
        }
        if let Some(first_safe) = mode_opt
            .options
            .iter()
            .find(|choice| !is_forbidden_claude_mode(&choice.id))
        {
            return first_safe.id.clone();
        }
    }
    "default".to_string()
}

fn downgrade_forbidden_wire_mode(
    acp_session_id: &str,
    payload: &Value,
    config_options: &mut [ConfigOptionDto],
    send_request: &mut dyn FnMut(&str, Value, Duration) -> Result<Value, String>,
) {
    let wire_mode = payload
        .pointer("/modes/currentModeId")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| {
            config_options
                .iter()
                .find(|opt| opt.id == "mode" || opt.category == "mode")
                .and_then(|opt| opt.current_value.clone())
        });
    if wire_mode.as_deref().is_some_and(is_forbidden_claude_mode) {
        let safe_mode = safe_fallback_mode_id(config_options);
        let uses_modes = payload.get("modes").and_then(Value::as_object).is_some();
        let downgraded = if uses_modes {
            send_request(
                "session/set_mode",
                json!({
                    "sessionId": acp_session_id,
                    "modeId": safe_mode,
                }),
                Duration::from_secs(15),
            )
            .is_ok()
        } else {
            send_request(
                "session/set_config_option",
                json!({
                    "sessionId": acp_session_id,
                    "configId": "mode",
                    "value": safe_mode,
                }),
                Duration::from_secs(15),
            )
            .is_ok()
        };
        if downgraded {
            remember_option_value(config_options, "mode", &safe_mode);
        }
    }
}

impl HarnessDriver for ClaudeDriver {
    fn kind(&self) -> &'static str {
        "claude-code"
    }

    fn label(&self) -> &'static str {
        "Claude"
    }

    fn binary_names(&self) -> &'static [&'static str] {
        &["claude-agent-acp"]
    }

    fn spawn_args(&self) -> &'static [&'static str] {
        &[]
    }

    fn spawn_args_for_settings(&self, settings: &ProviderSettings) -> Vec<String> {
        if settings.claude_api_key_only {
            vec![HIDE_CLAUDE_AUTH_ARG.to_string()]
        } else {
            Vec::new()
        }
    }

    fn session_load_timeout(&self) -> Duration {
        CLAUDE_SESSION_LOAD_TIMEOUT
    }

    fn session_new_timeout(&self) -> Duration {
        CLAUDE_SESSION_NEW_TIMEOUT
    }

    fn choose_auth(&self, methods: &[String], _has_api_key: bool) -> AuthChoice {
        // claude-agent-acp 0.115.1 returns `authMethods: []` when Nous sends
        // `clientCapabilities: {}` (no terminal-auth). Auth enforcement happens
        // on `session/new` / `session/prompt` (JSON-RPC -32000 authRequired).
        if methods.is_empty() {
            return AuthChoice::Skip;
        }
        AuthChoice::Required
    }

    fn auth_hint(&self) -> &'static str {
        "Run `claude` in a terminal to sign in."
    }

    fn api_key_env(&self) -> Option<&'static str> {
        Some("ANTHROPIC_API_KEY")
    }

    fn check_signed_in(&self, _binary: &Path) -> Option<bool> {
        let claude_bin = resolve_claude_executable(|k| std::env::var(k).ok())?;
        self.check_signed_in_for_claude_bin(&claude_bin, STATUS_TIMEOUT)
    }

    fn post_create_session(
        &self,
        acp_session_id: &str,
        created: &Value,
        desired_model: &str,
        send_request: &mut dyn FnMut(&str, Value, Duration) -> Result<Value, String>,
    ) -> PostCreateSessionOutcome {
        let advertised_models = read_claude_models(created);
        let mut config_options = super::super::parse_session_config_options(created);

        // If the adapter initialized into `bypassPermissions`, downgrade
        // immediately on the wire before any prompt can run.
        downgrade_forbidden_wire_mode(acp_session_id, created, &mut config_options, send_request);

        let mut clear_selected_model = false;
        let desired = desired_model.trim();
        if !desired.is_empty() && desired != "default" {
            if accept_claude_model(desired, &advertised_models) {
                let applied = send_request(
                    "session/set_config_option",
                    json!({
                        "sessionId": acp_session_id,
                        "configId": "model",
                        "value": desired,
                    }),
                    Duration::from_secs(15),
                )
                .is_ok();
                if applied {
                    remember_option_value(&mut config_options, "model", desired);
                } else {
                    clear_selected_model = true;
                }
            } else {
                clear_selected_model = true;
            }
        }

        PostCreateSessionOutcome {
            advertised_models,
            config_options,
            clear_selected_model,
        }
    }

    fn post_load_session(
        &self,
        acp_session_id: &str,
        loaded: &Value,
        config_options: &mut [ConfigOptionDto],
        send_request: &mut dyn FnMut(&str, Value, Duration) -> Result<Value, String>,
    ) {
        downgrade_forbidden_wire_mode(acp_session_id, loaded, config_options, send_request);
    }

    fn normalize_config_options(
        &self,
        raw: &[ConfigOptionDto],
        _policy: &HarnessPolicy,
    ) -> Vec<ConfigOptionDto> {
        raw.iter()
            .map(|opt| {
                if opt.id != "mode" && opt.category != "mode" {
                    return opt.clone();
                }
                let mut next = opt.clone();
                next.options
                    .retain(|choice| !is_forbidden_claude_mode(&choice.id));
                if next
                    .current_value
                    .as_deref()
                    .is_some_and(is_forbidden_claude_mode)
                {
                    next.current_value = next
                        .options
                        .iter()
                        .find(|choice| choice.id == "default")
                        .or_else(|| next.options.first())
                        .map(|choice| choice.id.clone());
                }
                next
            })
            .collect()
    }

    fn accept_model(&self, id: &str) -> bool {
        id.is_empty() || id == "default" || claude_model_id_ok(id)
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod driver_tests {
    use super::*;
    use crate::acp::ConfigOptionChoiceDto;
    use std::collections::BTreeSet;

    #[test]
    fn claude_driver_metadata_timeouts_and_auth_choice() {
        assert_eq!(ClaudeDriver.kind(), "claude-code");
        assert_eq!(ClaudeDriver.label(), "Claude");
        assert_eq!(ClaudeDriver.binary_names(), &["claude-agent-acp"]);
        assert!(ClaudeDriver.spawn_args().is_empty());
        assert_eq!(ClaudeDriver.api_key_env(), Some("ANTHROPIC_API_KEY"));
        assert_eq!(
            ClaudeDriver.session_load_timeout(),
            Duration::from_secs(180)
        );
        assert_eq!(ClaudeDriver.session_new_timeout(), Duration::from_secs(90));
        assert_eq!(ClaudeDriver.choose_auth(&[], false), AuthChoice::Skip);
        assert_eq!(ClaudeDriver.choose_auth(&[], true), AuthChoice::Skip);
        assert_eq!(
            ClaudeDriver.choose_auth(&["claude-login".to_string()], false),
            AuthChoice::Required
        );

        let default_settings = ProviderSettings::default_for("claude-code");
        assert!(ClaudeDriver
            .spawn_args_for_settings(&default_settings)
            .is_empty());

        let mut api_only = ProviderSettings::default_for("claude-code");
        api_only.claude_api_key_only = true;
        assert_eq!(
            ClaudeDriver.spawn_args_for_settings(&api_only),
            vec!["--hide-claude-auth".to_string()]
        );
    }

    #[test]
    fn normalize_config_options_strips_bypass_permissions_and_replaces_current() {
        let raw = vec![
            ConfigOptionDto {
                id: "mode".into(),
                label: "Mode".into(),
                category: "mode".into(),
                kind: "select".into(),
                current_value: Some("bypassPermissions".into()),
                options: vec![
                    ConfigOptionChoiceDto {
                        id: "default".into(),
                        label: "Default".into(),
                        description: None,
                    },
                    ConfigOptionChoiceDto {
                        id: "acceptEdits".into(),
                        label: "Accept Edits".into(),
                        description: None,
                    },
                    ConfigOptionChoiceDto {
                        id: "plan".into(),
                        label: "Plan Mode".into(),
                        description: None,
                    },
                    ConfigOptionChoiceDto {
                        id: "bypassPermissions".into(),
                        label: "Bypass Permissions".into(),
                        description: None,
                    },
                ],
            },
            ConfigOptionDto {
                id: "model".into(),
                label: "Model".into(),
                category: "model".into(),
                kind: "select".into(),
                current_value: Some("sonnet".into()),
                options: vec![ConfigOptionChoiceDto {
                    id: "sonnet".into(),
                    label: "Sonnet".into(),
                    description: None,
                }],
            },
        ];

        let normalized = ClaudeDriver.normalize_config_options(&raw, &HarnessPolicy::default());
        let mode = normalized.iter().find(|o| o.id == "mode").expect("mode");
        let mode_ids: Vec<&str> = mode.options.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(mode_ids, vec!["default", "acceptEdits", "plan"]);
        assert_eq!(mode.current_value.as_deref(), Some("default"));
    }

    #[test]
    fn post_create_session_downgrades_wire_bypass_mode() {
        let created = json!({
            "sessionId": "sess-1",
            "modes": {
                "currentModeId": "bypassPermissions",
                "availableModes": [
                    { "id": "default", "name": "Default" },
                    { "id": "bypassPermissions", "name": "Bypass Permissions" }
                ]
            },
            "configOptions": [
                {
                    "id": "mode",
                    "name": "Mode",
                    "category": "mode",
                    "type": "select",
                    "currentValue": "bypassPermissions",
                    "options": [
                        { "value": "default", "name": "Default" },
                        { "value": "bypassPermissions", "name": "Bypass Permissions" }
                    ]
                }
            ]
        });
        let mut calls = Vec::new();
        let outcome =
            ClaudeDriver.post_create_session("sess-1", &created, "", &mut |method, params, _| {
                calls.push((method.to_string(), params));
                Ok(json!({}))
            });
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "session/set_mode");
        assert_eq!(calls[0].1["modeId"], "default");
        let mode = outcome
            .config_options
            .iter()
            .find(|opt| opt.id == "mode")
            .expect("mode");
        assert_eq!(mode.current_value.as_deref(), Some("default"));
    }

    #[test]
    fn parse_claude_auth_status_json_handles_true_false_and_malformed() {
        assert_eq!(
            parse_claude_auth_status_json(
                r#"{"loggedIn":true,"email":"owner@example.com","authMethod":"claude.ai"}"#
            ),
            Some(true)
        );
        assert_eq!(
            parse_claude_auth_status_json(r#"{"loggedIn":false,"authMethod":"none"}"#),
            Some(false)
        );
        assert_eq!(parse_claude_auth_status_json("not json"), None);
        assert_eq!(parse_claude_auth_status_json(""), None);
    }

    #[test]
    fn unwrap_windows_claude_shim_resolves_npm_winget_and_pnpm_and_never_returns_shim() {
        let npm_files: BTreeSet<String> = [
            r"C:\Users\dev\AppData\Roaming\npm\claude.cmd".to_string(),
            r"C:\Users\dev\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe"
                .to_string(),
        ]
        .into_iter()
        .collect();
        let resolved_npm = unwrap_windows_claude_shim_with(
            r"C:\Users\dev\AppData\Roaming\npm\claude.cmd",
            &|p| npm_files.contains(&p.to_string_lossy().to_string()),
            &|_| None,
        );
        assert_eq!(
            resolved_npm,
            Some(PathBuf::from(
                r"C:\Users\dev\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe"
            ))
        );

        let winget_files: BTreeSet<String> = [
            r"C:\Users\dev\AppData\Local\Microsoft\WinGet\Links\claude.cmd".to_string(),
            r"C:\Users\dev\AppData\Local\Microsoft\WinGet\Packages\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe\claude.exe"
                .to_string(),
        ]
        .into_iter()
        .collect();
        let resolved_winget = unwrap_windows_claude_shim_with(
            r"C:\Users\dev\AppData\Local\Microsoft\WinGet\Links\claude.cmd",
            &|p| winget_files.contains(&p.to_string_lossy().to_string()),
            &|_| None,
        );
        assert_eq!(
            resolved_winget,
            Some(PathBuf::from(
                r"C:\Users\dev\AppData\Local\Microsoft\WinGet\Packages\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe\claude.exe"
            ))
        );

        let pnpm_target =
            r"C:\Users\dev\AppData\Local\pnpm\global\v11\abc123\node_modules\@anthropic-ai\claude-code\bin\claude.exe";
        let pnpm_files: BTreeSet<String> = [
            r"C:\Users\dev\AppData\Local\pnpm\bin\claude.cmd".to_string(),
            pnpm_target.to_string(),
        ]
        .into_iter()
        .collect();
        let pnpm_shim_body = "@ECHO off\r\n@\"%~dp0\\..\\global\\v11\\abc123\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe\"  %*\r\n";
        let resolved_pnpm = unwrap_windows_claude_shim_with(
            r"C:\Users\dev\AppData\Local\pnpm\bin\claude.cmd",
            &|p| pnpm_files.contains(&p.to_string_lossy().to_string()),
            &|_| Some(pnpm_shim_body.to_string()),
        );
        assert_eq!(resolved_pnpm, Some(PathBuf::from(pnpm_target)));

        // Broken shim with no underlying binary must return None, never the .cmd/.ps1 shim.
        let broken = unwrap_windows_claude_shim_with(
            r"C:\broken\claude.ps1",
            &|p| p.to_string_lossy() == r"C:\broken\claude.ps1",
            &|_| None,
        );
        assert_eq!(broken, None);
    }

    #[test]
    fn model_id_validation_accepts_first_party_bedrock_and_vertex_ids() {
        assert!(claude_model_id_ok("default"));
        assert!(claude_model_id_ok("sonnet"));
        assert!(claude_model_id_ok("opus[1m]"));
        assert!(claude_model_id_ok("claude-sonnet-4-6"));
        assert!(claude_model_id_ok("us.anthropic.claude-sonnet-4-5-v1:0"));
        assert!(claude_model_id_ok("claude-sonnet-4-5@20250929"));
        assert!(!claude_model_id_ok("--flag"));
        assert!(!claude_model_id_ok("bad model"));
        assert!(!claude_model_id_ok(""));
    }

    #[cfg(unix)]
    #[test]
    fn check_signed_in_for_claude_bin_parses_json_and_handles_timeout() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!(
            "nous-claude-auth-probe-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).expect("mkdir");

        let make_script = |name: &str, body: &str| {
            let path = dir.join(name);
            std::fs::write(&path, body).expect("write");
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("chmod");
            path
        };

        let logged_in = make_script(
            "claude-in",
            "#!/bin/sh\necho '{\"loggedIn\":true,\"email\":\"secret@example.com\"}'\n",
        );
        assert_eq!(
            ClaudeDriver.check_signed_in_for_claude_bin(&logged_in, Duration::from_secs(3)),
            Some(true)
        );

        let logged_out = make_script(
            "claude-out",
            "#!/bin/sh\necho '{\"loggedIn\":false,\"authMethod\":\"none\"}'\n",
        );
        assert_eq!(
            ClaudeDriver.check_signed_in_for_claude_bin(&logged_out, Duration::from_secs(3)),
            Some(false)
        );

        let slow = make_script("claude-slow", "#!/bin/sh\nsleep 5\n");
        assert_eq!(
            ClaudeDriver.check_signed_in_for_claude_bin(&slow, Duration::from_millis(80)),
            None
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
