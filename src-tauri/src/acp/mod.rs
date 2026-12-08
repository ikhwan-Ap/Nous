//! ACP desk for a local coding CLI.
//!
//! Speaks the Agent Client Protocol over stdio to one allowlisted binary:
//! - `NOUS_HARNESS=cursor-agent` (default) runs `cursor-agent acp`.
//! - `NOUS_HARNESS=grok-build` runs `grok agent stdio`.
//! - `NOUS_HARNESS=agy` runs `agy acp`.
//! - `NOUS_HARNESS=claude-code` runs `claude-agent-acp` (v1 ACP adapter;
//!   defaults to the user's own Claude Code CLI login; `--hide-claude-auth`
//!   when `claudeApiKeyOnly` is enabled).
//!
//! Live text stays in this process and is emitted to the operator window.
//! PostgreSQL receives only the bounded activity the TypeScript mapper accepts.

pub(crate) mod cli_discovery;
pub mod commands;
pub mod context_bridge;
pub(crate) mod handoff_capsule;
pub(crate) mod integrations;
pub mod permissions;
pub(crate) mod process_tree;
pub(crate) mod protocol;
pub mod provider_env;
pub mod stderr_ring;
pub mod thread_index;
pub(crate) mod fallback;
pub(crate) mod resume;
pub mod turn_watchdog;
pub mod types;
pub mod workspace_cwd;

pub use fallback::FALLBACK_REPLAY_CONFIRM_TIMEOUT;
pub use handoff_capsule::HandoffContextSummaryDto;
pub use workspace_cwd::{WorkspaceCwdDto, WorkspaceCwdError, WorkspaceCwdSource};
pub use turn_watchdog::{
    SystemTurnClock, TurnClock, TurnWatchdogConfig, DEFAULT_CANCEL_WAIT_TIMEOUT,
    DEFAULT_TURN_IDLE_TIMEOUT, DEFAULT_WATCHDOG_POLL_INTERVAL, MAX_QUEUED_FOLLOWUPS,
    REASON_HARNESS_KILLED_AFTER_CANCEL, REASON_TURN_IDLE_TIMEOUT,
    REASON_TURN_MAX_DURATION_EXCEEDED,
};
pub use resume::{
    contains_reserved_host_context_delimiter, is_continuity_handoff_echo,
    CONTINUITY_HANDOFF_FOOTER, CONTINUITY_HANDOFF_HEADER, MAX_CONTINUITY_HANDOFF_BYTES,
};
pub use types::{
    AcpReply, ConfigOptionChoiceDto, ConfigOptionDto, FileRow, HarnessCard, HarnessReadinessEntry,
    Message, ModelChoice, ModelState, PlanRow, ThreadSnapshot, ToolRow,
};
#[cfg(test)]
pub(in crate::acp) use resume::{
    build_continuity_handoff_block, continuity_record_label, sanitize_handoff_token,
};
pub(in crate::acp) use resume::session_load_replay_went_idle;
pub(in crate::acp) use types::{
    config_option_value_ok, parse_config_option_choice, parse_config_option_dto,
    parse_session_config_options, usable_id, BoundedLineOutcome, BoundedToolFact,
    ContinuityHandoffMetadata, GrokWatchdogState, Meta, PendingFallbackReplayEntry, ReapOutcome,
    Thread, ThreadFallbackState, TranscriptHold,
};
use integrations::antigravity::turn_outcome::classify_agy_turn_outcome;
use fallback::FallbackAttemptOutcome;
use turn_watchdog::{
    allow_and_touch_session_update, begin_prompt_turn_in_rt, is_terminal_tool_status,
    mark_all_threads_for_session_recovery_in_rt, merge_tool_call_update, queued_message_previews,
    should_reject_permission_for_inactive_turn, touch_turn_activity_in_rt, ActiveTurnGuard,
    PromptOutcome, ThreadTurnState, TurnErrorDetail, TurnFinishStep,
};

use crate::endpoint::LocalAdmissionAuthority;
#[cfg(test)]
use crate::keychain::InMemoryKeychain;
use crate::keychain::KeychainBackend;
#[cfg(not(test))]
use crate::keychain::OsKeychain;
use crate::settings_store::{
    is_valid_project_id, resolve_effective_settings, AuthMode, GlobalSettings, ProviderSettings,
    SettingsStore,
};
use context_bridge::{
    fetch_first_prompt_k5_context, is_k5_context_echo, ContextStatusDto, K5_START_CONTEXT_TIMEOUT,
};
use integrations::antigravity::{agy_model_from_env, reported_agy_current_model, AgyDriver};
use integrations::claude::{claude_model_from_env, is_forbidden_claude_mode};
use integrations::cursor::cursor_model_from_env;
use integrations::grok::grok_model_from_env;
use integrations::{
    driver_named, initial_kind, AuthChoice, HarnessDriver, PostCreateSessionOutcome, ALL_HARNESSES,
};
use permissions::{
    evaluate_permission, policy_change_fact, resolve_user_permission_choice, PendingPermissionDto,
    PendingPermissionEntry, PermissionEvaluation, PermissionPolicy, PermissionResolution,
    ThreadGrantMap, PERMISSION_PROMPT_TIMEOUT,
};
#[cfg(test)]
use protocol::push_message;
use protocol::{
    clip, extract_message_id, push_message_with_id, relative_location, RpcError, TEXT_LIMIT,
};
use provider_env::{
    build_harness_spawn_spec, is_third_party_agy_model_id, resolve_provider_credential,
    ActiveSource, HarnessPolicy,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
#[cfg(test)]
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant};
use stderr_ring::{pump_stderr, StderrRing};
use tauri::{AppHandle, Emitter};
#[cfg(test)]
use thread_index::safe_persisted_thread_title;
use thread_index::{
    compute_cwd_digest, now_iso8601_utc, sanitize_persisted_thread_title, ResumableThreadRow,
    ThreadIndexStore,
};

const OPERATOR: &str = crate::ipc::OPERATOR_WINDOW_LABEL;
pub(in crate::acp) const PROMPT_LIMIT: usize = 65_536;
/// Hard cap on a single newline-delimited ACP JSON-RPC stdout frame (2 MiB).
pub const MAX_ACP_STDOUT_LINE_BYTES: usize = 2 * 1024 * 1024;
pub const GROK_PERMISSION_WATCHDOG_SECS: u64 = 20;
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

pub(in crate::acp) fn initial_model_for_harness(harness: &str) -> String {
    match harness {
        "grok-build" => grok_model_from_env(),
        "cursor-agent" => cursor_model_from_env(),
        "agy" => agy_model_from_env(),
        "claude-code" => claude_model_from_env(),
        _ => String::new(),
    }
}

/// Evaluate OQ-2 fail-closed safe-default guarantee against **wire-state**
/// `outcome` (MUST run BEFORE `normalize_options_for_harness` so local hiding
/// cannot rewrite `current_value` to mask a failed wire override).
pub(in crate::acp) fn agy_missing_non_claude_default(
    harness: &str,
    desired_model: &str,
    created: &Value,
    outcome: &PostCreateSessionOutcome,
) -> bool {
    if harness != "agy" {
        return false;
    }
    let desired = desired_model.trim();
    let explicit_pick_succeeded =
        !desired.is_empty() && desired != "default" && !outcome.clear_selected_model;
    if explicit_pick_succeeded {
        return false;
    }
    let raw_created_opts = parse_session_config_options(created);
    let model_opt = outcome
        .config_options
        .iter()
        .find(|opt| opt.id == "model" || opt.category == "model");
    if let Some(opt) = model_opt {
        if opt
            .current_value
            .as_deref()
            .is_some_and(is_third_party_agy_model_id)
        {
            return true;
        }
        if !opt.options.is_empty()
            && opt
                .options
                .iter()
                .all(|choice| is_third_party_agy_model_id(&choice.id))
        {
            return true;
        }
        if opt.current_value.is_none() {
            if opt
                .options
                .first()
                .is_some_and(|choice| is_third_party_agy_model_id(&choice.id))
            {
                return true;
            }
            if reported_agy_current_model(created, &raw_created_opts)
                .as_deref()
                .is_some_and(is_third_party_agy_model_id)
            {
                return true;
            }
        }
    } else {
        if !outcome.advertised_models.is_empty()
            && outcome
                .advertised_models
                .iter()
                .all(|choice| is_third_party_agy_model_id(&choice.id))
        {
            return true;
        }
        if outcome.clear_selected_model
            && (reported_agy_current_model(created, &raw_created_opts)
                .as_deref()
                .is_some_and(is_third_party_agy_model_id)
                || outcome
                    .advertised_models
                    .first()
                    .is_some_and(|choice| is_third_party_agy_model_id(&choice.id)))
        {
            return true;
        }
    }
    false
}

/// Host-state failure reason returned fail-closed when an internal `AcpRuntime`
/// mutex has been poisoned by a prior panic.
pub const HOST_STATE_POISONED: &str = "host_state_poisoned";

/// Opaque fingerprint of the spawn configuration currently running in `child`.
/// Uses a SHA-256 digest of `ChildSpawnSpec` so raw secrets are never retained.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::acp) struct SpawnFingerprint {
    pub(in crate::acp) harness: String,
    pub(in crate::acp) spec_sha256: String,
    pub(in crate::acp) auth_mode: AuthMode,
    pub(in crate::acp) cli_signed_in: Option<bool>,
}

/// Cohesive session, thread, child-process, JSON-RPC, watchdog, and emitter
/// state guarded by `Shared::runtime` (Lock rank 1).
pub(in crate::acp) struct RuntimeState {
    pub(in crate::acp) meta: Meta,
    pub(in crate::acp) threads: Vec<Thread>,
    pub(in crate::acp) child: Option<Child>,
    pub(in crate::acp) child_spawn_fingerprint: Option<SpawnFingerprint>,
    pub(in crate::acp) pending: HashMap<i64, Sender<Value>>,
    pub(in crate::acp) next_id: i64,
    pub(in crate::acp) generation: u64,
    pub(in crate::acp) app: Option<AppHandle>,
    pub(in crate::acp) active_source: ActiveSource,
    pub(in crate::acp) thread_active_sources: HashMap<String, ActiveSource>,
    pub(in crate::acp) thread_handoff_summaries: HashMap<String, HandoffContextSummaryDto>,
    pub(in crate::acp) thread_task_ids: HashMap<String, String>,
    pub(in crate::acp) grok_watchdogs: HashMap<String, GrokWatchdogState>,
    pub(in crate::acp) next_watchdog_token: u64,
    pub(in crate::acp) grok_watchdog_timeout: Duration,
    pub(in crate::acp) k5_context_timeout: Duration,
    pub(in crate::acp) turn_states: HashMap<String, ThreadTurnState>,
    pub(in crate::acp) turn_watchdog_config: TurnWatchdogConfig,
    pub(in crate::acp) turn_clock: Arc<dyn TurnClock>,
    /// True when the active child's `initialize` response advertised
    /// `sessionCapabilities.resume` (US-23 / G7). Reset on child stop/respawn.
    pub(in crate::acp) agent_supports_session_resume: bool,
    /// True when the active child's `initialize` response advertised
    /// `loadSession` / `sessionCapabilities.load`. Reset on child stop/respawn.
    pub(in crate::acp) agent_supports_load_session: bool,
    /// Per-harness observed ACP auth state (`true` on `ensure()` ready, `false`
    /// on `auth_required` failure) so readiness and fallback eligibility survive
    /// harness switches without probing or spawning `agy`.
    pub(in crate::acp) observed_auth: BTreeMap<String, bool>,
    #[cfg(test)]
    pub(in crate::acp) session_load_timeout: Duration,
}

/// Cohesive permission-policy, thread-grant, pending-approval, and 1-hop
/// fallback/replay confirmation state guarded by `Shared::policy` (Lock rank 2).
pub(in crate::acp) struct PolicyState {
    pub(in crate::acp) permission_policy: PermissionPolicy,
    pub(in crate::acp) thread_grants: ThreadGrantMap,
    pub(in crate::acp) pending_permissions: HashMap<String, PendingPermissionEntry>,
    pub(in crate::acp) permission_timeout: Duration,
    pub(in crate::acp) thread_fallback_states: HashMap<String, ThreadFallbackState>,
    pub(in crate::acp) harness_cooldowns: HashMap<String, Instant>,
    pub(in crate::acp) pending_fallback_replays: HashMap<String, PendingFallbackReplayEntry>,
    pub(in crate::acp) fallback_replay_timeout: Duration,
}

/// Shared state for [`AcpRuntime`].
///
/// # Lock-Acquisition Order
///
/// Production mutexes are consolidated into four locks with a single strictly
/// ascending acquisition order. Never acquire a lower-ranked lock while
/// holding a higher-ranked lock, and never hold `runtime`, `policy`, or
/// `stderr` across blocking stdio I/O, child reaping, channel `recv_timeout`,
/// HTTP requests, store disk I/O, or Tauri window emissions:
///
/// 1. `runtime` (`Mutex<RuntimeState>`) — session metadata, threads, child
///    handle, JSON-RPC pending map/id/generation, watchdog state, app handle.
/// 2. `policy` (`Mutex<PolicyState>`) — permission policy, thread grants,
///    pending permission prompts, fallback state, cooldowns, pending replays.
/// 3. `stdin` (`Mutex<Option<ChildStdin>>`) — child stdio pipe write handle
///    (always acquired alone for pipe writes; never nested with 1 or 2).
/// 4. `stderr` (`Arc<Mutex<StderrRing>>`) — leaf lock shared with `pump_stderr`
///    (never acquires any other lock).
///
/// All production lock acquisitions go through `lock_runtime`, `lock_policy`,
/// and `lock_stdin` and fail closed (`HOST_STATE_POISONED` / graceful reader
/// exit) if a mutex is poisoned.
pub(in crate::acp) struct Shared {
    pub(in crate::acp) runtime: Mutex<RuntimeState>,
    pub(in crate::acp) policy: Mutex<PolicyState>,
    pub(in crate::acp) stdin: Mutex<Option<std::process::ChildStdin>>,
    pub(in crate::acp) stderr: Arc<Mutex<StderrRing>>,
    pub(in crate::acp) settings_store: SettingsStore,
    pub(in crate::acp) thread_index: ThreadIndexStore,
    pub(in crate::acp) keychain: Arc<dyn KeychainBackend>,
    #[cfg(test)]
    pub(in crate::acp) recorded_for_test: Mutex<Vec<Value>>,
    #[cfg(test)]
    pub(in crate::acp) emitted_for_test: Mutex<Vec<Value>>,
    #[cfg(test)]
    pub(in crate::acp) admission_endpoint_for_test: Mutex<Option<PathBuf>>,
    #[cfg(test)]
    pub(in crate::acp) driver_overrides_for_test: Mutex<HashMap<String, Arc<dyn HarnessDriver>>>,
    #[cfg(test)]
    pub(in crate::acp) signed_in_overrides_for_test: Mutex<HashMap<String, Option<bool>>>,
    #[cfg(test)]
    pub(in crate::acp) max_stdout_buf_cap_for_test: AtomicUsize,
    #[cfg(test)]
    pub(in crate::acp) before_prompt_write_hook_for_test: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl Shared {
    pub(in crate::acp) fn is_poisoned(&self) -> bool {
        self.runtime.is_poisoned()
            || self.policy.is_poisoned()
            || self.stdin.is_poisoned()
            || self.stderr.is_poisoned()
    }

    pub(in crate::acp) fn check_not_poisoned(&self) -> Result<(), &'static str> {
        if self.is_poisoned() {
            Err(HOST_STATE_POISONED)
        } else {
            Ok(())
        }
    }

    pub(in crate::acp) fn lock_runtime(
        &self,
    ) -> Result<MutexGuard<'_, RuntimeState>, &'static str> {
        self.runtime.lock().map_err(|_| HOST_STATE_POISONED)
    }

    pub(in crate::acp) fn lock_policy(
        &self,
    ) -> Result<MutexGuard<'_, PolicyState>, &'static str> {
        self.policy.lock().map_err(|_| HOST_STATE_POISONED)
    }

    pub(in crate::acp) fn lock_stdin(
        &self,
    ) -> Result<MutexGuard<'_, Option<std::process::ChildStdin>>, &'static str> {
        self.stdin.lock().map_err(|_| HOST_STATE_POISONED)
    }
}

pub struct AcpRuntime {
    pub(in crate::acp) shared: Shared,
}

pub(in crate::acp) use cli_discovery::version_line;
pub(in crate::acp) use process_tree::reap_child;

fn initial_bound_project_id() -> Option<String> {
    #[cfg(test)]
    {
        None
    }
    #[cfg(not(test))]
    {
        for key in ["NOUS_PROJECT_ID", "NOUS_PROJECT"] {
            if let Ok(raw) = std::env::var(key) {
                let trimmed = raw.trim();
                if is_valid_project_id(trimmed) {
                    return Some(trimmed.to_string());
                }
            }
        }
        None
    }
}

fn harness_cwd(settings_store: &SettingsStore, project_id: Option<&str>) -> PathBuf {
    workspace_cwd::resolve_startup_workspace_cwd(settings_store, project_id)
}

impl AcpRuntime {
    pub fn new() -> Arc<Self> {
        #[cfg(test)]
        let keychain: Arc<dyn KeychainBackend> = Arc::new(InMemoryKeychain::new());
        #[cfg(not(test))]
        let keychain: Arc<dyn KeychainBackend> = Arc::new(OsKeychain::new());
        Self::with_stores(
            SettingsStore::default(),
            ThreadIndexStore::default(),
            keychain,
        )
    }

    pub fn with_stores(
        settings_store: SettingsStore,
        thread_index: ThreadIndexStore,
        keychain: Arc<dyn KeychainBackend>,
    ) -> Arc<Self> {
        let harness = initial_kind();
        let initial_project_id = initial_bound_project_id();
        let startup_policy = settings_store
            .load()
            .map(|settings| {
                let empty_readiness = BTreeMap::new();
                resolve_effective_settings(
                    &settings,
                    initial_project_id.as_deref(),
                    &empty_readiness,
                    |k| std::env::var(k).ok(),
                )
                .permissions
                .to_permission_policy()
            })
            .unwrap_or_default();
        let initial_cwd = harness_cwd(&settings_store, initial_project_id.as_deref());
        Arc::new(Self {
            shared: Shared {
                runtime: Mutex::new(RuntimeState {
                    meta: Meta {
                        model: initial_model_for_harness(&harness),
                        harness,
                        models: Vec::new(),
                        ready: false,
                        reason: None,
                        error_code: None,
                        error_message: None,
                        session_token: String::new(),
                        cwd: initial_cwd,
                        project_id: initial_project_id,
                    },
                    threads: Vec::new(),
                    child: None,
                    child_spawn_fingerprint: None,
                    pending: HashMap::new(),
                    next_id: 1,
                    generation: 0,
                    app: None,
                    active_source: ActiveSource::None,
                    thread_active_sources: HashMap::new(),
                    thread_handoff_summaries: HashMap::new(),
                    thread_task_ids: HashMap::new(),
                    grok_watchdogs: HashMap::new(),
                    next_watchdog_token: 1,
                    grok_watchdog_timeout: Duration::from_secs(GROK_PERMISSION_WATCHDOG_SECS),
                    k5_context_timeout: K5_START_CONTEXT_TIMEOUT,
                    turn_states: HashMap::new(),
                    turn_watchdog_config: TurnWatchdogConfig::from_env(),
                    turn_clock: Arc::new(SystemTurnClock::new()),
                    agent_supports_session_resume: false,
                    agent_supports_load_session: false,
                    observed_auth: BTreeMap::new(),
                    #[cfg(test)]
                    session_load_timeout: Duration::ZERO,
                }),
                policy: Mutex::new(PolicyState {
                    permission_policy: startup_policy,
                    thread_grants: ThreadGrantMap::default(),
                    pending_permissions: HashMap::new(),
                    permission_timeout: PERMISSION_PROMPT_TIMEOUT,
                    thread_fallback_states: HashMap::new(),
                    harness_cooldowns: HashMap::new(),
                    pending_fallback_replays: HashMap::new(),
                    fallback_replay_timeout: FALLBACK_REPLAY_CONFIRM_TIMEOUT,
                }),
                stdin: Mutex::new(None),
                stderr: Arc::new(Mutex::new(StderrRing::new())),
                settings_store,
                thread_index,
                keychain,
                #[cfg(test)]
                recorded_for_test: Mutex::new(Vec::new()),
                #[cfg(test)]
                emitted_for_test: Mutex::new(Vec::new()),
                #[cfg(test)]
                admission_endpoint_for_test: Mutex::new(None),
                #[cfg(test)]
                driver_overrides_for_test: Mutex::new(HashMap::new()),
                #[cfg(test)]
                signed_in_overrides_for_test: Mutex::new(HashMap::new()),
                #[cfg(test)]
                max_stdout_buf_cap_for_test: AtomicUsize::new(0),
                #[cfg(test)]
                before_prompt_write_hook_for_test: Mutex::new(None),
            },
        })
    }

    pub fn is_state_poisoned(&self) -> bool {
        self.shared.is_poisoned()
    }

    pub fn settings_store(&self) -> &SettingsStore {
        &self.shared.settings_store
    }

    pub fn thread_index(&self) -> &ThreadIndexStore {
        &self.shared.thread_index
    }

    pub fn keychain(&self) -> &Arc<dyn KeychainBackend> {
        &self.shared.keychain
    }

    pub fn active_harness_name(&self) -> String {
        if self.shared.is_poisoned() {
            return String::new();
        }
        self.shared
            .lock_runtime()
            .map(|rt| rt.meta.harness.clone())
            .unwrap_or_default()
    }

    pub fn bound_project_id(&self) -> Option<String> {
        if self.shared.is_poisoned() {
            return None;
        }
        self.shared
            .lock_runtime()
            .ok()
            .and_then(|rt| rt.meta.project_id.clone())
    }

    pub fn bind_project_id(&self, project_id: Option<String>) {
        if self.shared.is_poisoned() {
            return;
        }
        let clean = project_id.and_then(|raw| {
            let trimmed = raw.trim().to_string();
            is_valid_project_id(&trimmed).then_some(trimmed)
        });
        {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return;
            };
            rt.meta.project_id = clean.clone();
        }
        if let Ok(global) = self.shared.settings_store.load() {
            let empty_readiness = BTreeMap::new();
            let effective = resolve_effective_settings(
                &global,
                clean.as_deref(),
                &empty_readiness,
                |k| std::env::var(k).ok(),
            );
            self.set_permission_policy(effective.permissions.to_permission_policy());
            if let Some(ref pid) = clean
                && global
                    .projects
                    .get(pid)
                    .and_then(|p| p.workspace_cwd.as_deref())
                    .is_some()
                {
                    self.sync_workspace_cwd_from_settings(&global);
                }
        }
    }

    pub fn bind_session_token(&self, session: &str) -> bool {
        if self.shared.is_poisoned() {
            return false;
        }
        let trimmed = session.trim();
        if !usable_id(trimmed) {
            return false;
        }
        let Ok(mut rt) = self.shared.lock_runtime() else {
            return false;
        };
        rt.meta.session_token = trimmed.to_string();
        true
    }

    pub fn session_token(&self) -> String {
        if self.shared.is_poisoned() {
            return String::new();
        }
        self.shared
            .lock_runtime()
            .map(|rt| rt.meta.session_token.clone())
            .unwrap_or_default()
    }

    /// Call `/api/host-control/session/bootstrap` and bind the server-issued
    /// durable `sessionToken` into `meta.session_token` so cold-restart `acp_resume`
    /// and subsequent `nous_events` writes succeed without calling `acp_open` first.
    pub fn bootstrap_session(&self, session: &str) -> Result<(u16, String), crate::contract::Refusal> {
        self.shared
            .check_not_poisoned()
            .map_err(|_| crate::contract::Refusal::HostUnavailable)?;
        let (status, body) = self.admission_authority().bootstrap_session(session)?;
        if (200..300).contains(&status)
            && let Ok(parsed) = serde_json::from_str::<Value>(&body) {
                if let Some(token) = parsed
                    .get("sessionToken")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| usable_id(s))
                    && !self.bind_session_token(token) {
                        return Err(crate::contract::Refusal::HostUnavailable);
                    }
                if let Some(project_id) = parsed
                    .get("projectId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|id| is_valid_project_id(id))
                {
                    self.bind_project_id(Some(project_id.to_string()));
                } else if self.bound_project_id().is_none()
                    && let Some(slug) = parsed
                        .get("projectSlug")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|id| is_valid_project_id(id))
                    {
                        self.bind_project_id(Some(slug.to_string()));
                    }
            }
        Ok((status, body))
    }

    fn has_driver_override(&self, kind: &str) -> bool {
        #[cfg(test)]
        {
            self.shared
                .driver_overrides_for_test
                .lock()
                .ok()
                .is_some_and(|map| map.contains_key(kind))
        }
        #[cfg(not(test))]
        {
            let _ = kind;
            false
        }
    }

    pub fn workspace_cwd(&self) -> PathBuf {
        if self.shared.is_poisoned() {
            return PathBuf::new();
        }
        self.shared
            .lock_runtime()
            .map(|rt| rt.meta.cwd.clone())
            .unwrap_or_default()
    }

    pub fn is_child_running(&self) -> bool {
        if self.shared.is_poisoned() {
            return false;
        }
        let Ok(mut rt) = self.shared.lock_runtime() else {
            return false;
        };
        match rt.child.as_mut() {
            Some(proc) => matches!(proc.try_wait(), Ok(None)),
            None => false,
        }
    }

    pub(in crate::acp) fn has_running_or_loading_thread(&self) -> bool {
        if self.shared.is_poisoned() {
            return false;
        }
        self.shared
            .lock_runtime()
            .is_ok_and(|rt| rt.threads.iter().any(|t| t.status == "running" || t.loading_session))
    }

    pub(in crate::acp) fn with_driver<R>(
        &self,
        kind: &str,
        f: impl FnOnce(&dyn HarnessDriver) -> R,
    ) -> Result<R, &'static str> {
        #[cfg(test)]
        {
            let override_driver = self
                .shared
                .driver_overrides_for_test
                .lock()
                .ok()
                .and_then(|map| map.get(kind).cloned());
            if let Some(driver) = override_driver {
                return Ok(f(driver.as_ref()));
            }
        }
        let driver = driver_named(kind)?;
        Ok(f(driver))
    }

    pub(in crate::acp) fn session_load_timeout_for(&self, harness_kind: &str) -> Duration {
        #[cfg(test)]
        {
            if let Ok(rt) = self.shared.lock_runtime()
                && !rt.session_load_timeout.is_zero() {
                    return rt.session_load_timeout;
                }
        }
        self.with_driver(harness_kind, |driver| driver.session_load_timeout())
            .unwrap_or(Duration::from_secs(90))
    }

    pub(in crate::acp) fn session_new_timeout_for(&self, harness_kind: &str) -> Duration {
        self.with_driver(harness_kind, |driver| driver.session_new_timeout())
            .unwrap_or(Duration::from_secs(90))
    }

    pub(in crate::acp) fn harness_policy_for(&self, harness_kind: &str) -> HarnessPolicy {
        if self.shared.is_poisoned() {
            return HarnessPolicy::fail_closed();
        }
        let bound_project = self.bound_project_id();
        let global = self.shared.settings_store.load().unwrap_or_default();
        let empty_readiness = BTreeMap::new();
        let effective = resolve_effective_settings(
            &global,
            bound_project.as_deref(),
            &empty_readiness,
            |k| std::env::var(k).ok(),
        );
        let auth_mode = effective
            .providers
            .get(harness_kind)
            .map(|p| p.auth_mode)
            .unwrap_or_default();
        HarnessPolicy {
            auth_mode,
            hide_third_party_agy_models: effective.hide_third_party_agy_models,
            use_os_keychain: effective.use_os_keychain,
        }
    }

    pub(in crate::acp) fn normalize_options_for_harness(
        &self,
        harness_kind: &str,
        raw: &[ConfigOptionDto],
    ) -> Vec<ConfigOptionDto> {
        let policy = self.harness_policy_for(harness_kind);
        self.with_driver(harness_kind, |driver| {
            driver.normalize_config_options(raw, &policy)
        })
        .unwrap_or_else(|_| raw.to_vec())
    }

    #[cfg(test)]
    pub(in crate::acp) fn resolve_provider_binary_with_path(
        &self,
        kind: &str,
        settings: Option<&ProviderSettings>,
        search_path: Option<&str>,
    ) -> Option<PathBuf> {
        if let Some(cfg) = settings {
            let custom = cfg.binary_path.trim();
            if !custom.is_empty() {
                let candidate = PathBuf::from(custom);
                return cli_discovery::is_custom_binary_runnable(&candidate).then_some(candidate);
            }
        }
        let Some(path_str) = search_path else {
            let _ = self.with_driver(kind, |driver| driver.binary_names());
            return None;
        };
        self.with_driver(kind, |driver| {
            cli_discovery::resolve_binary_in_path(driver.binary_names(), path_str)
        })
        .ok()
        .flatten()
    }

    pub(in crate::acp) fn resolve_provider_binary(
        &self,
        kind: &str,
        settings: Option<&ProviderSettings>,
    ) -> Option<PathBuf> {
        #[cfg(test)]
        {
            self.resolve_provider_binary_with_path(kind, settings, None)
        }
        #[cfg(not(test))]
        {
            if let Some(cfg) = settings {
                let custom = cfg.binary_path.trim();
                if !custom.is_empty() {
                    let candidate = PathBuf::from(custom);
                    return cli_discovery::is_custom_binary_runnable(&candidate)
                        .then_some(candidate);
                }
            }
            self.with_driver(kind, |driver| {
                cli_discovery::resolve_binary_from_env(driver.binary_names(), |k| {
                    std::env::var(k).ok()
                })
            })
            .ok()
            .flatten()
        }
    }

    pub(in crate::acp) fn probe_native_cli_signed_in(
        &self,
        kind: &str,
        binary: Option<&Path>,
    ) -> Option<bool> {
        #[cfg(test)]
        {
            if let Some(overridden) = self
                .shared
                .signed_in_overrides_for_test
                .lock()
                .ok()
                .and_then(|map| map.get(kind).copied())
            {
                return overridden;
            }
        }
        if kind == "grok-build" {
            return None;
        }
        #[cfg(test)]
        {
            let _ = binary;
            None
        }
        #[cfg(not(test))]
        {
            binary.and_then(|path| {
                self.with_driver(kind, |d| d.check_signed_in(path))
                    .ok()
                    .flatten()
            })
        }
    }

    pub fn harness_readiness_entries(
        &self,
        global: &GlobalSettings,
        project_id: Option<&str>,
    ) -> BTreeMap<String, HarnessReadinessEntry> {
        if self.shared.is_poisoned() {
            return BTreeMap::new();
        }
        let (active, ready, reason, observed_auth) = match self.shared.lock_runtime() {
            Ok(rt) => (
                rt.meta.harness.clone(),
                rt.meta.ready,
                rt.meta.reason.clone(),
                rt.observed_auth.clone(),
            ),
            Err(_) => (
                String::new(),
                false,
                Some(HOST_STATE_POISONED.to_string()),
                BTreeMap::new(),
            ),
        };
        let empty_map = BTreeMap::new();
        let prelim =
            resolve_effective_settings(global, project_id, &empty_map, |k| std::env::var(k).ok());
        let mut out = BTreeMap::new();
        for driver in ALL_HARNESSES {
            let kind = driver.kind();
            let p_settings = prelim
                .providers
                .get(kind)
                .cloned()
                .unwrap_or_else(|| ProviderSettings::default_for(kind));
            let binary = self.resolve_provider_binary(kind, Some(&p_settings));
            let cli_signed_in = self.probe_native_cli_signed_in(kind, binary.as_deref());
            let cred = resolve_provider_credential(
                kind,
                &p_settings,
                prelim.use_os_keychain,
                cli_signed_in,
                self.shared.keychain.as_ref(),
                |k| std::env::var(k).ok(),
            );
            let signed_in = if active == kind && reason.as_deref() == Some("auth_required") {
                Some(false)
            } else if (cred.has_secret() && binary.is_some()) || (active == kind && ready) {
                Some(true)
            } else if cli_signed_in.is_some() {
                cli_signed_in
            } else if binary.is_some() {
                observed_auth.get(kind).copied()
            } else {
                None
            };
            out.insert(
                kind.to_string(),
                HarnessReadinessEntry {
                    cli_signed_in,
                    signed_in,
                },
            );
        }
        out
    }

    pub fn harness_readiness_map_for_project(
        &self,
        global: &GlobalSettings,
        project_id: Option<&str>,
    ) -> BTreeMap<String, Option<bool>> {
        self.harness_readiness_entries(global, project_id)
            .into_iter()
            .map(|(k, v)| (k, v.signed_in))
            .collect()
    }

    pub fn harness_readiness_map(&self, global: &GlobalSettings) -> BTreeMap<String, Option<bool>> {
        let bound = self.bound_project_id();
        self.harness_readiness_map_for_project(global, bound.as_deref())
    }

    pub(in crate::acp) fn persist_thread_index_row(&self, execution_id: &str) {
        let row = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return;
            };
            let active_source = rt
                .thread_active_sources
                .get(execution_id)
                .copied()
                .unwrap_or(rt.active_source);
            let cwd = &rt.meta.cwd;
            rt.threads
                .iter()
                .find(|t| t.execution_id == execution_id)
                .map(|t| ResumableThreadRow {
                    execution_id: t.execution_id.clone(),
                    harness: t.harness.clone(),
                    acp_session_id: t.acp_session_id.clone(),
                    cwd_digest: compute_cwd_digest(cwd),
                    title: sanitize_persisted_thread_title(&t.title, &t.harness),
                    status: t.status.clone(),
                    base_sha: t.base_sha.clone(),
                    head_sha: t.head_sha.clone(),
                    selected_model: t.selected_model.clone(),
                    selected_options: t.selected_options.clone(),
                    active_source,
                    updated_at: now_iso8601_utc(),
                })
        };
        if let Some(row) = row {
            let _ = self.shared.thread_index.upsert(row);
        }
    }

    pub fn set_permission_policy(&self, policy: PermissionPolicy) {
        if self.shared.is_poisoned() {
            return;
        }
        if let Ok(mut state) = self.shared.lock_policy() {
            state.permission_policy = policy;
        }
    }

    pub fn permission_policy(&self) -> PermissionPolicy {
        if self.shared.is_poisoned() {
            return PermissionPolicy::fail_closed();
        }
        self.shared
            .lock_policy()
            .map(|state| state.permission_policy)
            .unwrap_or_else(|_| PermissionPolicy::fail_closed())
    }

    pub(in crate::acp) fn try_update_permission_policy(
        &self,
        auto_allow_workspace: bool,
        ask_pathless_commands: bool,
        ask_all_writes: Option<bool>,
    ) -> Result<PermissionPolicy, &'static str> {
        self.shared.check_not_poisoned()?;
        let (execution_id, harness, prev, next) = {
            // Lock order: 1. runtime -> 2. policy. If either is poisoned, no
            // policy mutation or event recording happens.
            let rt = self.shared.lock_runtime()?;
            let mut policy_state = self.shared.lock_policy()?;
            let prev = policy_state.permission_policy;
            let next = PermissionPolicy {
                auto_allow_workspace,
                ask_pathless_commands,
                ask_all_writes: ask_all_writes.unwrap_or(prev.ask_all_writes),
            };
            policy_state.permission_policy = next;
            let (execution_id, harness) = if let Some(last) = rt.threads.last() {
                (last.execution_id.clone(), last.harness.clone())
            } else {
                ("acp.policy".to_string(), rt.meta.harness.clone())
            };
            (execution_id, harness, prev, next)
        };
        let (reason_code, decision, label) = policy_change_fact(prev, next);
        self.record(
            &execution_id,
            "permission_policy_changed",
            json!({
                "label": label,
                "harness": harness,
                "decision": decision,
                "reasonCode": reason_code,
                "status": "active",
            }),
        );
        Ok(next)
    }

    pub fn update_permission_policy(
        &self,
        auto_allow_workspace: bool,
        ask_pathless_commands: bool,
        ask_all_writes: Option<bool>,
    ) -> PermissionPolicy {
        self.try_update_permission_policy(
            auto_allow_workspace,
            ask_pathless_commands,
            ask_all_writes,
        )
        .unwrap_or_else(|_| PermissionPolicy::fail_closed())
    }

    pub fn pending_permissions(&self, execution_id: Option<&str>) -> Vec<PendingPermissionDto> {
        if self.shared.is_poisoned() {
            return Vec::new();
        }
        let Ok(policy_state) = self.shared.lock_policy() else {
            return Vec::new();
        };
        let mut items: Vec<PendingPermissionDto> = policy_state
            .pending_permissions
            .iter()
            .filter(|(_, entry)| execution_id.is_none_or(|id| entry.execution_id == id))
            .map(|(request_id, entry)| entry.to_dto(request_id))
            .collect();
        items.sort_by(|a, b| {
            a.execution_id
                .cmp(&b.execution_id)
                .then_with(|| a.request_id.cmp(&b.request_id))
        });
        items
    }

    pub fn respond_permission(
        &self,
        request_id: &str,
        option_id: &str,
        allow_in_thread: bool,
    ) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        if !usable_id(request_id) {
            return AcpReply::failure("unknown_request");
        }
        let (entry, resolution) = {
            let Ok(mut policy_state) = self.shared.lock_policy() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            let Some(entry_ref) = policy_state.pending_permissions.get(request_id) else {
                return AcpReply::failure("unknown_request");
            };
            let (resolution, should_grant_thread) =
                match resolve_user_permission_choice(entry_ref, option_id, allow_in_thread) {
                    Ok(res) => res,
                    Err(reason) => return AcpReply::failure(reason),
                };
            let Some(entry) = policy_state.pending_permissions.remove(request_id) else {
                return AcpReply::failure("unknown_request");
            };
            if should_grant_thread {
                policy_state
                    .thread_grants
                    .grant(&entry.execution_id, entry.tool_kind, Instant::now());
            }
            (entry, resolution)
        };
        let status = match &resolution {
            PermissionResolution::Resolved { decision, .. } => *decision,
            PermissionResolution::Aborted => "denied",
        };
        let execution_id = entry.execution_id.clone();
        let harness = entry.harness.clone();
        self.touch_turn_activity(&execution_id);
        let _ = entry.sender.send(resolution);
        AcpReply::success(Some(execution_id), &harness, status)
    }

    pub fn bind_app(self: &Arc<Self>, app: AppHandle) {
        if self.shared.is_poisoned() {
            return;
        }
        if let Ok(mut rt) = self.shared.lock_runtime() {
            rt.app = Some(app);
        }
    }

    pub fn set_grok_permission_watchdog_timeout(&self, timeout: Duration) {
        if self.shared.is_poisoned() {
            return;
        }
        if let Ok(mut rt) = self.shared.lock_runtime() {
            rt.grok_watchdog_timeout = timeout;
        }
    }

    pub fn status(self: &Arc<Self>) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        let kind = match self.shared.lock_runtime() {
            Ok(rt) => rt.meta.harness.clone(),
            Err(reason) => return AcpReply::failure(reason),
        };
        if self.with_driver(&kind, |_| ()).is_err() {
            return AcpReply::failure("harness_unsupported");
        }
        let bound_project = self.bound_project_id();
        let global = self.shared.settings_store.load().unwrap_or_default();
        let empty_readiness = BTreeMap::new();
        let effective = resolve_effective_settings(
            &global,
            bound_project.as_deref(),
            &empty_readiness,
            |k| std::env::var(k).ok(),
        );
        let p_settings = effective.providers.get(&kind);
        if self.resolve_provider_binary(&kind, p_settings).is_none() {
            return AcpReply::failure("harness_missing");
        }
        {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            if rt.meta.ready {
                return AcpReply::success(None, &kind, "ready");
            }
            if rt.meta.reason.is_some() {
                return AcpReply::failure_with_detail(
                    rt.meta.reason.as_deref().unwrap_or("not_running"),
                    Some(&kind),
                    rt.meta.error_code,
                    rt.meta.error_message.clone(),
                );
            }
        }
        if let Err(err) = self.ensure() {
            return AcpReply::failure_with_detail(&err.reason, Some(&kind), err.code, err.message);
        }
        AcpReply::success(None, &kind, "ready")
    }

    pub fn threads(self: &Arc<Self>) -> Vec<ThreadSnapshot> {
        if self.shared.is_poisoned() {
            return Vec::new();
        }
        let Ok(rt) = self.shared.lock_runtime() else {
            return Vec::new();
        };
        rt.threads
            .iter()
            .map(|thread| {
                let thinking_ms = if thread.thinking_active {
                    thread
                        .thinking_started_at
                        .map_or(thread.thinking_ms, |started| {
                            thread
                                .thinking_ms
                                .saturating_add(started.elapsed().as_millis() as u64)
                        })
                } else {
                    thread.thinking_ms
                };
                let (queued_prompts, queued_messages) = rt
                    .turn_states
                    .get(&thread.execution_id)
                    .map(|ts| {
                        let count = ts.queued_followups.len().max(thread.queued_prompts);
                        let previews = queued_message_previews(&ts.queued_followups);
                        (count, previews)
                    })
                    .unwrap_or((thread.queued_prompts, Vec::new()));
                ThreadSnapshot {
                    execution_id: thread.execution_id.clone(),
                    prior_execution_id: thread.prior_execution_id.clone(),
                    title: thread.title.clone(),
                    status: thread.status.clone(),
                    harness: thread.harness.clone(),
                    messages: thread.messages.clone(),
                    tools: thread.tools.clone(),
                    plan: thread.plan.clone(),
                    files: thread.files.clone(),
                    usage: thread.usage.clone(),
                    opened_files: thread.opened_files.clone(),
                    edited_files: thread.edited_files.clone(),
                    base_sha: thread.base_sha.clone(),
                    head_sha: thread.head_sha.clone(),
                    thinking_active: thread.thinking_active,
                    thinking_ms,
                    config_options: thread.config_options.clone(),
                    queued_prompts,
                    queued_messages,
                }
            })
            .collect()
    }

    pub fn open(self: &Arc<Self>, session: &str) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        if !usable_id(session) {
            return AcpReply::failure("invalid_input");
        }
        if let Err(err) = self.ensure() {
            let active_harness = self
                .shared
                .lock_runtime()
                .ok()
                .map(|rt| rt.meta.harness.clone());
            return AcpReply::failure_with_detail(
                &err.reason,
                active_harness.as_deref(),
                err.code,
                err.message,
            );
        }
        #[cfg(test)]
        let test_endpoint = self
            .shared
            .admission_endpoint_for_test
            .lock()
            .ok()
            .and_then(|guard| guard.clone());
        #[cfg(test)]
        let start_reply = if test_endpoint.is_some() {
            LocalAdmissionAuthority::with_path(test_endpoint).start_session(session)
        } else {
            LocalAdmissionAuthority::default().start_session(session)
        };
        #[cfg(not(test))]
        let start_reply = LocalAdmissionAuthority::default().start_session(session);
        let (status, body) = match start_reply {
            Ok(reply) => reply,
            Err(_) => return AcpReply::failure("authority_unavailable"),
        };
        if !(200..300).contains(&status) {
            return AcpReply::failure("authority_unavailable");
        }
        let parsed: Value = match serde_json::from_str(&body) {
            Ok(value) => value,
            Err(_) => return AcpReply::failure("authority_unavailable"),
        };
        let execution_id = parsed
            .get("executionId")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_string();
        if !usable_id(&execution_id) {
            return AcpReply::failure("authority_unavailable");
        }
        let admitted_task_id = parsed
            .get("taskId")
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|id| usable_id(id))
            .map(str::to_string);
        if let Some(admitted_project_id) = parsed
            .get("projectId")
            .or_else(|| parsed.pointer("/identity/projectId"))
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|id| is_valid_project_id(id))
        {
            self.bind_project_id(Some(admitted_project_id.to_string()));
        }
        let (cwd, raw_model, harness) = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            (
                rt.meta.cwd.clone(),
                rt.meta.model.clone(),
                rt.meta.harness.clone(),
            )
        };
        let hide_third_party_agy =
            harness == "agy" && self.harness_policy_for("agy").hide_third_party_agy_models;
        let cleared_hidden_claude =
            hide_third_party_agy && is_third_party_agy_model_id(&raw_model);
        let model = if cleared_hidden_claude {
            String::new()
        } else {
            raw_model
        };
        let created = match self.request(
            "session/new",
            json!({ "cwd": cwd, "mcpServers": [] }),
            self.session_new_timeout_for(&harness),
        ) {
            Ok(value) => value,
            Err(err) => {
                if err.reason == "auth_required" {
                    self.fail_with_rpc(&err);
                    return AcpReply::failure_with_detail(
                        "auth_required",
                        Some(&harness),
                        err.code,
                        err.message,
                    );
                }
                let Ok(rt) = self.shared.lock_runtime() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                if rt.meta.reason.as_deref() == Some("protocol_frame_too_large") {
                    return AcpReply::failure("protocol_frame_too_large");
                }
                return AcpReply::failure_with_detail(
                    &err.reason,
                    Some(&harness),
                    err.code,
                    err.message,
                );
            }
        };
        let acp_session_id = created
            .get("sessionId")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_string();
        if acp_session_id.is_empty() || acp_session_id.len() > 200 {
            return AcpReply::failure("harness_refused");
        }
        let Ok(mut outcome) = self.with_driver(&harness, |driver| {
            driver.post_create_session(
                &acp_session_id,
                &created,
                &model,
                &mut |method, params, timeout| {
                    self.request(method, params, timeout).map_err(|e| e.reason)
                },
            )
        }) else {
            return AcpReply::failure("harness_unsupported");
        };
        if outcome.config_options.is_empty() {
            outcome.config_options = parse_session_config_options(&created);
        }
        if agy_missing_non_claude_default(&harness, &model, &created, &outcome) {
            self.stop_child(Duration::from_secs(1));
            if let Ok(mut rt) = self.shared.lock_runtime() {
                rt.meta.ready = false;
                rt.meta.reason = Some("no_default_model".into());
            } else {
                return AcpReply::failure(HOST_STATE_POISONED);
            }
            return AcpReply::failure("no_default_model");
        }
        outcome.config_options =
            self.normalize_options_for_harness(&harness, &outcome.config_options);
        if hide_third_party_agy {
            outcome
                .advertised_models
                .retain(|choice| !is_third_party_agy_model_id(&choice.id));
        }
        let uses_modes = created.get("modes").and_then(Value::as_object).is_some();
        let initial_config_options = outcome.config_options.clone();
        let active_source = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            rt.meta.session_token = session.to_string();
            if !outcome.advertised_models.is_empty() {
                rt.meta.models = outcome.advertised_models;
            }
            if outcome.clear_selected_model || cleared_hidden_claude {
                rt.meta.model.clear();
            }
            let initial_selected_model = if !model.is_empty() && !outcome.clear_selected_model {
                Some(model.clone())
            } else {
                None
            };
            rt.threads.push(Thread {
                execution_id: execution_id.clone(),
                prior_execution_id: None,
                pending_continuity_handoff: None,
                acp_session_id,
                harness: harness.clone(),
                title: "New thread".into(),
                status: "waiting".into(),
                messages: Vec::new(),
                tools: Vec::new(),
                plan: Vec::new(),
                files: Vec::new(),
                opened_files: Vec::new(),
                edited_files: Vec::new(),
                base_sha: None,
                head_sha: None,
                thinking_active: false,
                thinking_ms: 0,
                thinking_started_at: None,
                config_options: outcome.config_options,
                selected_model: initial_selected_model,
                selected_options: BTreeMap::new(),
                turn_index: 0,
                uses_modes,
                first_prompt_dispatched: false,
                k5_attached: false,
                k5_capsule_id: None,
                usage: String::new(),
                agent_bytes: 0,
                pending_stop_reason: None,
                queued_prompts: 0,
                unconsumed_user_prompt: None,
                consumed_prompt_message_id: None,
                active_prompt_rpc_id: None,
                watchdog_tripped: false,
                loading_session: false,
            });
            let source = rt.active_source;
            rt.thread_active_sources
                .insert(execution_id.clone(), source);
            if let Some(tid) = admitted_task_id {
                rt.thread_task_ids.insert(execution_id.clone(), tid);
            }
            source
        };
        {
            let Ok(mut policy_state) = self.shared.lock_policy() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            policy_state.thread_fallback_states.insert(
                execution_id.clone(),
                ThreadFallbackState {
                    visited_harnesses: BTreeSet::from([harness.clone()]),
                    last_k5_context_block: None,
                    rehydrated_from_index: false,
                },
            );
        }
        self.persist_thread_index_row(&execution_id);
        self.record(
            &execution_id,
            "session_started",
            json!({
                "label": "Session started",
                "status": "running",
                "harness": harness,
                "activeSource": active_source.as_str(),
            }),
        );
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": "waiting",
        }));
        if !initial_config_options.is_empty() {
            self.emit_config_options(&execution_id, &initial_config_options, "waiting");
        }
        AcpReply::success(Some(execution_id), &harness, "waiting")
    }

    pub fn prompt(self: &Arc<Self>, execution_id: &str, text: &str) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        if !usable_id(execution_id)
            || text.trim().is_empty()
            || text.len() > PROMPT_LIMIT
            || contains_reserved_host_context_delimiter(text)
        {
            return AcpReply::failure("invalid_input");
        }
        let initial_user_text = text.trim().to_string();
        enum PromptAcquire {
            Run {
                acp_session_id: String,
                thread_harness: String,
                is_first_prompt: bool,
                continuity_handoff: Option<String>,
                session_token: String,
                k5_timeout: Duration,
                needs_recovery: bool,
            },
            Queued {
                harness: String,
                queued_count: usize,
                queued_previews: Vec<String>,
            },
            Refused(AcpReply),
        }

        let acquire = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            let session_token = rt.meta.session_token.clone();
            let k5_timeout = rt.k5_context_timeout;
            let Some(thread_idx) = rt
                .threads
                .iter()
                .position(|thread| thread.execution_id == execution_id)
            else {
                return AcpReply::failure("unknown_thread");
            };
            if rt.threads[thread_idx].loading_session {
                PromptAcquire::Refused(AcpReply::failure("busy"))
            } else if rt
                .turn_states
                .get(execution_id)
                .is_some_and(|ts| ts.active.is_some())
            {
                // G5 (S step): Queue follow-up while a turn runs instead of returning "busy".
                let harness = rt.threads[thread_idx].harness.clone();
                let ts = rt
                    .turn_states
                    .entry(execution_id.to_string())
                    .or_default();
                if ts.queued_followups.len() >= MAX_QUEUED_FOLLOWUPS {
                    PromptAcquire::Refused(AcpReply::failure_for_thread(
                        execution_id.to_string(),
                        &harness,
                        "running",
                        "queue_full",
                    ))
                } else {
                    ts.queued_followups.push_back(initial_user_text.clone());
                    let queued_count = ts.queued_followups.len();
                    let queued_previews = queued_message_previews(&ts.queued_followups);
                    rt.threads[thread_idx].queued_prompts = queued_count;
                    PromptAcquire::Queued {
                        harness,
                        queued_count,
                        queued_previews,
                    }
                }
            } else if rt.threads[thread_idx].status == "running" {
                // Synthetic running state with no active turn loop to drain a queue.
                PromptAcquire::Refused(AcpReply::failure("busy"))
            } else {
                let thread = &mut rt.threads[thread_idx];
                let first = !thread.first_prompt_dispatched;
                thread.first_prompt_dispatched = true;
                let handoff = if first {
                    thread.pending_continuity_handoff.take()
                } else {
                    None
                };
                thread.status = "running".into();
                thread.pending_stop_reason = None;
                thread.watchdog_tripped = false;
                let sid = thread.acp_session_id.clone();
                let harness = thread.harness.clone();
                let needs_recovery =
                    begin_prompt_turn_in_rt(&mut rt, execution_id) || rt.meta.harness != harness;
                PromptAcquire::Run {
                    acp_session_id: sid,
                    thread_harness: harness,
                    is_first_prompt: first,
                    continuity_handoff: handoff,
                    session_token,
                    k5_timeout,
                    needs_recovery,
                }
            }
        };

        let (
            mut acp_session_id,
            mut thread_harness,
            mut is_first_prompt,
            mut continuity_handoff,
            session_token,
            k5_timeout,
            mut needs_recovery,
        ) = match acquire {
            PromptAcquire::Refused(reply) => return reply,
            PromptAcquire::Queued {
                harness,
                queued_count,
                queued_previews,
            } => {
                self.emit(json!({
                    "executionId": execution_id,
                    "kind": "queue",
                    "queuedPrompts": queued_count,
                    "queuedMessages": queued_previews,
                    "status": "running",
                }));
                return AcpReply::queued(execution_id.to_string(), &harness, queued_count);
            }
            PromptAcquire::Run {
                acp_session_id,
                thread_harness,
                is_first_prompt,
                continuity_handoff,
                session_token,
                k5_timeout,
                needs_recovery,
            } => (
                acp_session_id,
                thread_harness,
                is_first_prompt,
                continuity_handoff,
                session_token,
                k5_timeout,
                needs_recovery,
            ),
        };

        let mut turn_guard = ActiveTurnGuard::new(self, execution_id);
        let mut current_user_text = initial_user_text;

        loop {
            let mut recovery_error: Option<RpcError> = None;
            // Dogfood #4 fix: run session recovery (`ensure` + `session/resume` /
            // `session/load`) BEFORE pushing or emitting the new `"user"` prompt so
            // any history replayed during recovery renders before (not beneath) the
            // newest user message.
            if needs_recovery && !self.has_pre_write_user_cancel(execution_id) {
                self.emit(json!({
                    "executionId": execution_id,
                    "kind": "status",
                    "status": "running",
                }));
                match self.recover_session_after_kill(
                    execution_id,
                    &thread_harness,
                    &acp_session_id,
                ) {
                    Ok(recovered_sid) => acp_session_id = recovered_sid,
                    Err(err) => recovery_error = Some(err),
                }
            }
            if matches!(&recovery_error, Some(err) if err.reason == HOST_STATE_POISONED)
                || self.shared.is_poisoned()
            {
                return AcpReply::failure(HOST_STATE_POISONED);
            }
            let (turn_index, title_updated) = {
                let Ok(mut rt) = self.shared.lock_runtime() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                if let Some(thread) = rt
                    .threads
                    .iter_mut()
                    .find(|thread| thread.execution_id == execution_id)
                {
                    thread.unconsumed_user_prompt = Some(current_user_text.clone());
                    thread.consumed_prompt_message_id = None;
                    thread.turn_index = thread.turn_index.saturating_add(1);
                    let turn_index = thread.turn_index;
                    let title_updated = if thread.title == "New thread" {
                        thread.title =
                            sanitize_persisted_thread_title(&current_user_text, &thread.harness);
                        true
                    } else {
                        false
                    };
                    push_message_with_id(
                        &mut thread.messages,
                        "user",
                        &current_user_text,
                        None,
                        turn_index,
                    );
                    (turn_index, title_updated)
                } else {
                    (0, false)
                }
            };
            if title_updated {
                self.persist_thread_index_row(execution_id);
            }
            self.emit(json!({
                "executionId": execution_id,
                "kind": "message",
                "role": "user",
                "text": current_user_text,
                "status": "running",
                "turnIndex": turn_index,
            }));
            let mut prompt_blocks = Vec::with_capacity(3);
            let mut current_k5_block: Option<String> = None;
            if is_first_prompt {
                let authority = self.k5_authority();
                let attachment = fetch_first_prompt_k5_context(
                    &authority,
                    execution_id,
                    &session_token,
                    k5_timeout,
                );
                let handoff_summary = {
                    let Ok(mut rt) = self.shared.lock_runtime() else {
                        return AcpReply::failure(HOST_STATE_POISONED);
                    };
                    if let Some(thread) = rt
                        .threads
                        .iter_mut()
                        .find(|thread| thread.execution_id == execution_id)
                    {
                        thread.k5_attached = attachment.k5_attached;
                        thread.k5_capsule_id = attachment.capsule_id.clone();
                    }
                    rt.thread_handoff_summaries.get(execution_id).cloned()
                };
                self.emit(
                    attachment
                        .status_dto(execution_id)
                        .with_handoff(handoff_summary)
                        .emit_payload(),
                );
                if let Some(k5_block) = attachment.context_block {
                    current_k5_block = Some(k5_block.clone());
                    prompt_blocks.push(json!({ "type": "text", "text": k5_block }));
                }
                if let Some(ref handoff_block) = continuity_handoff {
                    prompt_blocks.push(json!({ "type": "text", "text": handoff_block }));
                }
                let Ok(mut policy_state) = self.shared.lock_policy() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                let entry = policy_state
                    .thread_fallback_states
                    .entry(execution_id.to_string())
                    .or_default();
                entry.visited_harnesses.insert(thread_harness.clone());
                entry.last_k5_context_block = current_k5_block.clone();
            } else {
                let Ok(policy_state) = self.shared.lock_policy() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                current_k5_block = policy_state
                    .thread_fallback_states
                    .get(execution_id)
                    .and_then(|s| s.last_k5_context_block.clone());
            }
            prompt_blocks.push(json!({ "type": "text", "text": current_user_text }));
            let prompt_outcome = if self.has_pre_write_user_cancel(execution_id) {
                PromptOutcome::UserCancelled
            } else if let Some(err) = recovery_error {
                if err.reason == HOST_STATE_POISONED {
                    PromptOutcome::Poisoned
                } else {
                    PromptOutcome::RpcError(err)
                }
            } else {
                self.run_prompt_with_watchdog(execution_id, &acp_session_id, prompt_blocks)
            };
            let mut is_user_stop = prompt_outcome.is_user_stop();
            let mut result = prompt_outcome.into_result().map_err(|err| {
                if err.reason == HOST_STATE_POISONED {
                    return err;
                }
                match self.shared.lock_runtime() {
                    Ok(rt) if rt.meta.reason.as_deref() == Some("protocol_frame_too_large") => {
                        RpcError::reason_only("protocol_frame_too_large")
                    }
                    Ok(_) => err,
                    Err(reason) => RpcError::reason_only(reason),
                }
            });
            self.disarm_grok_watchdog(execution_id);
            if matches!(&result, Err(err) if err.reason == HOST_STATE_POISONED)
                || self.shared.is_poisoned()
            {
                return AcpReply::failure(HOST_STATE_POISONED);
            }
            let (mut pending_stop, already_tripped) = {
                let Ok(mut rt) = self.shared.lock_runtime() else {
                    return AcpReply::failure(HOST_STATE_POISONED);
                };
                if let Some(thread) = rt
                    .threads
                    .iter_mut()
                    .find(|thread| thread.execution_id == execution_id)
                {
                    (thread.pending_stop_reason.take(), thread.watchdog_tripped)
                } else {
                    (None, false)
                }
            };
            if already_tripped
                || matches!(&result, Err(err) if err.reason == "grok_not_honoring_permissions")
            {
                turn_guard.disarm();
                let reply = self.finalize_early_turn_exit(
                    execution_id,
                    "interrupted",
                    AcpReply::failure("grok_not_honoring_permissions"),
                );
                self.persist_thread_index_row(execution_id);
                return reply;
            }

            // G1: Classify `agy` quota / upstream errors reported as `end_turn` / `refusal`
            // strictly from per-turn failed-tool or explicit termination-prefix evidence
            // (never from ordinary reply text), producing `rate_limit` (+ `resetAt`) /
            // `provider_error` BEFORE auto-fallback runs so `rate_limit` triggers fallback.
            let mut turn_error_detail: Option<TurnErrorDetail> = None;
            if !is_user_stop
                && thread_harness == "agy"
                && let Ok(ref value) = result
            {
                let stop_reason = value
                    .get("stopReason")
                    .and_then(Value::as_str)
                    .or(pending_stop.as_deref())
                    .unwrap_or("end_turn");
                let evidence = {
                    let Ok(mut rt) = self.shared.lock_runtime() else {
                        return AcpReply::failure(HOST_STATE_POISONED);
                    };
                    rt.turn_states
                        .get_mut(execution_id)
                        .map(|ts| std::mem::take(&mut ts.agy_evidence))
                        .unwrap_or_default()
                };
                if let Some(failure) = classify_agy_turn_outcome(stop_reason, &evidence) {
                    if failure.thread_broken
                        && let Ok(mut rt) = self.shared.lock_runtime()
                    {
                        let ts = rt
                            .turn_states
                            .entry(execution_id.to_string())
                            .or_default();
                        ts.needs_session_recovery = true;
                        ts.force_new_session_on_recovery = true;
                    }
                    let detail = TurnErrorDetail::from_agy_failure(&failure);
                    result = Err(RpcError {
                        reason: failure.reason.to_string(),
                        code: None,
                        message: Some(failure.message),
                    });
                    turn_error_detail = Some(detail);
                }
            }

            // Guarded 1-hop ACP desk auto-fallback (`OQ-1`, `OQ-2`, `OQ-4`, `OQ-7` / v2.4 `H4`).
            // A user Stop is never eligible for auto-fallback.
            if !is_user_stop
                && let Err(ref err) = result
            {
                match self.try_auto_fallback_turn(
                    execution_id,
                    &thread_harness,
                    &err.reason,
                    &current_user_text,
                    current_k5_block.as_deref(),
                    continuity_handoff.as_deref(),
                ) {
                    FallbackAttemptOutcome::NotEligible => {}
                    FallbackAttemptOutcome::CancelledConsentRequired => {
                        turn_guard.disarm();
                        return self.finalize_early_turn_exit(
                            execution_id,
                            "interrupted",
                            AcpReply::failure("consent_required"),
                        );
                    }
                    FallbackAttemptOutcome::Poisoned => {
                        return AcpReply::failure(HOST_STATE_POISONED);
                    }
                    FallbackAttemptOutcome::Replayed {
                        to_harness,
                        outcome: replay_outcome,
                    } => {
                        thread_harness = to_harness;
                        is_user_stop = replay_outcome.is_user_stop();
                        result = replay_outcome.into_result();
                        turn_error_detail = None;
                        if matches!(&result, Err(e) if e.reason == HOST_STATE_POISONED)
                            || self.shared.is_poisoned()
                        {
                            return AcpReply::failure(HOST_STATE_POISONED);
                        }
                        let (next_pending_stop, post_evidence) = {
                            let Ok(mut rt) = self.shared.lock_runtime() else {
                                return AcpReply::failure(HOST_STATE_POISONED);
                            };
                            let stop = rt
                                .threads
                                .iter_mut()
                                .find(|t| t.execution_id == execution_id)
                                .and_then(|t| t.pending_stop_reason.take());
                            let ev = if !is_user_stop && thread_harness == "agy" && result.is_ok() {
                                rt.turn_states
                                    .get_mut(execution_id)
                                    .map(|ts| std::mem::take(&mut ts.agy_evidence))
                            } else {
                                None
                            };
                            (stop, ev)
                        };
                        pending_stop = next_pending_stop;
                        if !is_user_stop
                            && thread_harness == "agy"
                            && let Ok(ref value) = result
                            && let Some(evidence) = post_evidence
                        {
                            let stop_reason = value
                                .get("stopReason")
                                .and_then(Value::as_str)
                                .or(pending_stop.as_deref())
                                .unwrap_or("end_turn");
                            if let Some(failure) = classify_agy_turn_outcome(stop_reason, &evidence)
                            {
                                if failure.thread_broken
                                    && let Ok(mut rt) = self.shared.lock_runtime()
                                {
                                    let ts = rt
                                        .turn_states
                                        .entry(execution_id.to_string())
                                        .or_default();
                                    ts.needs_session_recovery = true;
                                    ts.force_new_session_on_recovery = true;
                                }
                                turn_error_detail =
                                    Some(TurnErrorDetail::from_agy_failure(&failure));
                                result = Err(RpcError {
                                    reason: failure.reason.to_string(),
                                    code: None,
                                    message: Some(failure.message),
                                });
                            }
                        }
                    }
                }
            }

            match self.finalize_prompt_turn_or_next(
                execution_id,
                &thread_harness,
                &result,
                turn_error_detail.as_ref(),
                pending_stop.as_deref(),
                is_user_stop,
            ) {
                TurnFinishStep::Done(reply) => {
                    turn_guard.disarm();
                    return reply;
                }
                TurnFinishStep::RunNextQueued {
                    next_user_text,
                    acp_session_id: next_sid,
                    thread_harness: next_harness,
                    needs_recovery: next_recovery,
                } => {
                    current_user_text = next_user_text;
                    acp_session_id = next_sid;
                    thread_harness = next_harness;
                    needs_recovery = next_recovery;
                    is_first_prompt = false;
                    continuity_handoff = None;
                }
            }
        }
    }

    pub fn interrupt(self: &Arc<Self>, execution_id: &str) -> AcpReply {
        self.interrupt_turn(execution_id)
    }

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

    pub fn catalog(self: &Arc<Self>) -> Vec<HarnessCard> {
        if self.shared.is_poisoned() {
            return Vec::new();
        }
        let bound_project = self.bound_project_id();
        let global = self.shared.settings_store.load().unwrap_or_default();
        let readiness = self.harness_readiness_map_for_project(&global, bound_project.as_deref());
        let effective = resolve_effective_settings(
            &global,
            bound_project.as_deref(),
            &readiness,
            |k| std::env::var(k).ok(),
        );
        ALL_HARNESSES
            .iter()
            .map(|driver| {
                let kind = driver.kind();
                let p_settings = effective.providers.get(kind);
                let binary = self.resolve_provider_binary(kind, p_settings);
                let signed_in = readiness.get(kind).copied().flatten();
                HarnessCard {
                    kind: kind.to_string(),
                    label: driver.label().to_string(),
                    installed: binary.is_some(),
                    version: binary
                        .as_ref()
                        .and_then(|path| version_line(path))
                        .unwrap_or_default(),
                    signed_in,
                    auth_hint: driver.auth_hint().to_string(),
                }
            })
            .collect()
    }

    pub fn select(self: &Arc<Self>, kind: &str) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        if driver_named(kind).is_err() {
            return AcpReply::failure("harness_unsupported");
        }
        let running = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            rt.threads.iter().any(|thread| thread.status == "running")
        };
        if running {
            return AcpReply::failure("thread_running");
        }
        self.stop_child(Duration::from_secs(2));
        let Ok(mut rt) = self.shared.lock_runtime() else {
            return AcpReply::failure(HOST_STATE_POISONED);
        };
        mark_all_threads_for_session_recovery_in_rt(&mut rt);
        rt.meta.harness = kind.to_string();
        rt.meta.model = initial_model_for_harness(kind);
        rt.meta.models.clear();
        rt.meta.ready = false;
        rt.meta.reason = None;
        rt.meta.error_code = None;
        rt.meta.error_message = None;
        AcpReply::success(None, kind, "selected")
    }

    pub fn model_state(&self) -> ModelState {
        if self.shared.is_poisoned() {
            return ModelState {
                current: "default".into(),
                options: Vec::new(),
            };
        }
        let Ok(rt) = self.shared.lock_runtime() else {
            return ModelState {
                current: "default".into(),
                options: Vec::new(),
            };
        };
        let meta = &rt.meta;
        let mut options = vec![ModelChoice {
            id: "default".into(),
            label: "Provider default".into(),
        }];
        for choice in &meta.models {
            if !options.iter().any(|item| item.id == choice.id) {
                options.push(choice.clone());
            }
        }
        if !meta.model.is_empty() && !options.iter().any(|item| item.id == meta.model) {
            options.push(ModelChoice {
                id: meta.model.clone(),
                label: meta.model.clone(),
            });
        }
        ModelState {
            current: if meta.model.is_empty() {
                "default".into()
            } else {
                meta.model.clone()
            },
            options,
        }
    }

    pub fn set_model(self: &Arc<Self>, model: &str) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        let chosen = if model == "default" {
            String::new()
        } else {
            model.to_string()
        };
        let (target_harness, last_execution_id, session_id, thread_model_ids, advertised) = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            if let Some(last) = rt.threads.last() {
                let listed: Vec<String> = last
                    .config_options
                    .iter()
                    .find(|opt| opt.id == "model" || opt.category == "model")
                    .map(|opt| opt.options.iter().map(|c| c.id.clone()).collect())
                    .unwrap_or_default();
                let sid = if last.acp_session_id.is_empty() {
                    None
                } else {
                    Some(last.acp_session_id.clone())
                };
                (
                    last.harness.clone(),
                    Some(last.execution_id.clone()),
                    sid,
                    listed,
                    rt.meta.models.clone(),
                )
            } else {
                (
                    rt.meta.harness.clone(),
                    None,
                    None,
                    Vec::new(),
                    rt.meta.models.clone(),
                )
            }
        };
        let driver_ok = self
            .with_driver(&target_harness, |driver| driver.accept_model(&chosen))
            .unwrap_or(false);
        if !driver_ok {
            return AcpReply::failure("model_rejected");
        }
        if target_harness == "agy"
            && is_third_party_agy_model_id(&chosen)
            && self.harness_policy_for("agy").hide_third_party_agy_models
        {
            return AcpReply::failure("model_rejected");
        }
        if !chosen.is_empty() {
            if !thread_model_ids.is_empty() {
                if !thread_model_ids.iter().any(|id| id == &chosen) {
                    return AcpReply::failure("model_rejected");
                }
            } else if !advertised.is_empty() && !advertised.iter().any(|item| item.id == chosen) {
                return AcpReply::failure("model_rejected");
            }
        }
        if !chosen.is_empty()
            && let Some(session_id) = session_id
                && let Err(err) = self.request(
                    "session/set_config_option",
                    json!({
                        "sessionId": session_id,
                        "configId": "model",
                        "value": chosen,
                    }),
                    Duration::from_secs(15),
                ) {
                    if err.reason == HOST_STATE_POISONED {
                        return AcpReply::failure(HOST_STATE_POISONED);
                    }
                    return AcpReply::failure("model_rejected");
                }
        {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            if let Some(ref exec_id) = last_execution_id
                && let Some(thread) = rt.threads.iter_mut().find(|t| t.execution_id == *exec_id) {
                    if chosen.is_empty() {
                        thread.selected_model = None;
                        thread.selected_options.remove("model");
                    } else {
                        thread.selected_model = Some(chosen.clone());
                        thread.selected_options.remove("model");
                        for opt in &mut thread.config_options {
                            if opt.id == "model" || opt.category == "model" {
                                opt.current_value = Some(chosen.clone());
                            }
                        }
                    }
                }
            rt.meta.model = chosen;
        }
        if let Some(ref exec_id) = last_execution_id {
            self.persist_thread_index_row(exec_id);
        }
        AcpReply::success(None, &target_harness, "model")
    }

    /// Dynamically switch a harness-advertised session config option or mode.
    ///
    /// Uses `session/set_mode` when `config_id == "mode"` and the open session
    /// advertised ACP `modes`, otherwise `session/set_config_option`.
    pub fn set_option(
        self: &Arc<Self>,
        execution_id: &str,
        config_id: &str,
        value: &str,
    ) -> AcpReply {
        if self.shared.is_poisoned() {
            return AcpReply::failure(HOST_STATE_POISONED);
        }
        if !usable_id(execution_id) || !usable_id(config_id) || !config_option_value_ok(value) {
            return AcpReply::failure("invalid_input");
        }
        let (acp_session_id, uses_modes, thread_harness, needs_driver_model_check) = {
            let Ok(rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            let Some(thread) = rt
                .threads
                .iter()
                .find(|thread| thread.execution_id == execution_id)
            else {
                return AcpReply::failure("unknown_thread");
            };
            let mut needs_check = false;
            if !thread.config_options.is_empty() {
                let Some(option) = thread.config_options.iter().find(|opt| opt.id == config_id)
                else {
                    return AcpReply::failure("model_rejected");
                };
                if !option.options.is_empty()
                    && !option.options.iter().any(|choice| choice.id == value)
                {
                    return AcpReply::failure("model_rejected");
                }
            } else if config_id == "model" {
                needs_check = true;
            }
            (
                thread.acp_session_id.clone(),
                thread.uses_modes,
                thread.harness.clone(),
                needs_check,
            )
        };
        if needs_driver_model_check
            && !self
                .with_driver(&thread_harness, |driver| driver.accept_model(value))
                .unwrap_or(false)
        {
            return AcpReply::failure("model_rejected");
        }
        if thread_harness == "claude-code"
            && config_id == "mode"
            && is_forbidden_claude_mode(value)
        {
            return AcpReply::failure("model_rejected");
        }
        if thread_harness == "agy"
            && config_id == "model"
            && is_third_party_agy_model_id(value)
            && self.harness_policy_for("agy").hide_third_party_agy_models
        {
            return AcpReply::failure("model_rejected");
        }
        let rpc_result = if config_id == "mode" && uses_modes {
            self.request(
                "session/set_mode",
                json!({
                    "sessionId": acp_session_id,
                    "modeId": value,
                }),
                Duration::from_secs(15),
            )
        } else {
            self.request(
                "session/set_config_option",
                json!({
                    "sessionId": acp_session_id,
                    "configId": config_id,
                    "value": value,
                }),
                Duration::from_secs(15),
            )
        };
        let rpc_value = match rpc_result {
            Ok(v) => v,
            Err(err) if err.reason == HOST_STATE_POISONED => {
                return AcpReply::failure(HOST_STATE_POISONED);
            }
            Err(_) => return AcpReply::failure("model_rejected"),
        };
        let raw_options = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            if config_id == "model" {
                rt.meta.model = value.to_string();
            }
            if let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            {
                if let Some(arr) = rpc_value.get("configOptions").and_then(Value::as_array) {
                    let parsed: Vec<ConfigOptionDto> = arr
                        .iter()
                        .take(16)
                        .filter_map(parse_config_option_dto)
                        .collect();
                    if !parsed.is_empty() {
                        thread.config_options = parsed;
                    }
                }
                for opt in &mut thread.config_options {
                    if opt.id == config_id {
                        opt.current_value = Some(value.to_string());
                    }
                }
                if config_id == "model" {
                    thread.selected_model = Some(value.to_string());
                    thread.selected_options.remove("model");
                } else {
                    thread
                        .selected_options
                        .insert(config_id.to_string(), value.to_string());
                }
                Some(thread.config_options.clone())
            } else {
                None
            }
        };
        let (updated_options, thread_status) = if let Some(opts) = raw_options {
            let normalized = self.normalize_options_for_harness(&thread_harness, &opts);
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return AcpReply::failure(HOST_STATE_POISONED);
            };
            if let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            {
                thread.config_options = normalized.clone();
                (normalized, thread.status.clone())
            } else {
                (normalized, "waiting".to_string())
            }
        } else {
            (Vec::new(), "waiting".to_string())
        };
        self.emit_config_options(execution_id, &updated_options, &thread_status);
        self.persist_thread_index_row(execution_id);
        AcpReply::success(Some(execution_id.to_string()), &thread_harness, &thread_status)
    }

    pub fn context_status(&self, execution_id: Option<&str>) -> ContextStatusDto {
        if self.shared.is_poisoned() {
            return ContextStatusDto::absent(execution_id.unwrap_or(""));
        }
        let Ok(rt) = self.shared.lock_runtime() else {
            return ContextStatusDto::absent(execution_id.unwrap_or(""));
        };
        let target = match execution_id {
            Some(id) => rt.threads.iter().find(|thread| thread.execution_id == id),
            None => rt.threads.last(),
        };
        match target {
            Some(thread) => ContextStatusDto {
                execution_id: thread.execution_id.clone(),
                k5_attached: thread.k5_attached,
                capsule_id: if thread.k5_attached {
                    thread.k5_capsule_id.clone()
                } else {
                    None
                },
                handoff: rt.thread_handoff_summaries.get(&thread.execution_id).cloned(),
            },
            None => ContextStatusDto::absent(execution_id.unwrap_or("")),
        }
    }

    pub(in crate::acp) fn emit_config_options(
        &self,
        execution_id: &str,
        config_options: &[ConfigOptionDto],
        status: &str,
    ) {
        self.emit(json!({
            "executionId": execution_id,
            "kind": "config_options",
            "configOptions": config_options,
            "status": status,
        }));
    }

    pub(in crate::acp) fn admission_authority(&self) -> LocalAdmissionAuthority {
        #[cfg(test)]
        {
            let override_path = self
                .shared
                .admission_endpoint_for_test
                .lock()
                .ok()
                .and_then(|guard| guard.clone());
            LocalAdmissionAuthority::with_path(override_path)
        }
        #[cfg(not(test))]
        {
            LocalAdmissionAuthority::default()
        }
    }

    fn k5_authority(&self) -> LocalAdmissionAuthority {
        self.admission_authority()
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

    fn clear_thread_grants_and_pending(&self, execution_id: &str) {
        let (aborted, aborted_replays) = {
            let Ok(mut policy_state) = self.shared.lock_policy() else {
                return;
            };
            policy_state.thread_grants.clear_execution(execution_id);
            let perm_keys: Vec<String> = policy_state
                .pending_permissions
                .iter()
                .filter(|(_, entry)| entry.execution_id == execution_id)
                .map(|(k, _)| k.clone())
                .collect();
            let aborted: Vec<PendingPermissionEntry> = perm_keys
                .into_iter()
                .filter_map(|key| policy_state.pending_permissions.remove(&key))
                .collect();
            let replay_keys: Vec<String> = policy_state
                .pending_fallback_replays
                .iter()
                .filter(|(_, entry)| entry.execution_id == execution_id)
                .map(|(k, _)| k.clone())
                .collect();
            let aborted_replays: Vec<PendingFallbackReplayEntry> = replay_keys
                .into_iter()
                .filter_map(|key| policy_state.pending_fallback_replays.remove(&key))
                .collect();
            (aborted, aborted_replays)
        };
        for entry in aborted {
            let _ = entry.sender.send(PermissionResolution::Aborted);
        }
        for replay in aborted_replays {
            let _ = replay.sender.send(false);
        }
    }

    pub(in crate::acp) fn handle_permission_request(
        self: &Arc<Self>,
        id: Value,
        params: &Value,
    ) {
        let cancel_reply = || {
            let _ = self.write_line(
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "outcome": { "outcome": "cancelled" } }
                })
                .to_string(),
            );
        };
        if self.shared.is_poisoned() {
            cancel_reply();
            return;
        }
        let session_id = params
            .get("sessionId")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let title = clip(
            params
                .pointer("/toolCall/title")
                .or_else(|| params.get("title"))
                .and_then(|value| value.as_str())
                .unwrap_or("Permission"),
            80,
        );
        let thread_info = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                cancel_reply();
                return;
            };
            let found = rt
                .threads
                .iter()
                .find(|thread| thread.acp_session_id == session_id)
                .map(|thread| (thread.execution_id.clone(), thread.harness.clone()));
            if let Some((ref exec_id, _)) = found {
                if should_reject_permission_for_inactive_turn(&rt, exec_id) {
                    drop(rt);
                    cancel_reply();
                    return;
                }
                rt.grok_watchdogs.remove(exec_id);
                touch_turn_activity_in_rt(&mut rt, exec_id);
            }
            found.map(|(exec_id, harness)| (exec_id, harness, rt.meta.cwd.clone(), rt.generation))
        };
        let Some((execution_id, thread_harness, cwd, captured_gen)) = thread_info else {
            cancel_reply();
            return;
        };

        let outcome = {
            let Ok(mut policy_state) = self.shared.lock_policy() else {
                cancel_reply();
                return;
            };
            let policy = policy_state.permission_policy;
            evaluate_permission(
                params,
                &cwd,
                &policy,
                &mut policy_state.thread_grants,
                &execution_id,
                Instant::now(),
            )
        };

        if outcome.expired_thread_grant {
            self.record_permission_decided(
                &execution_id,
                &thread_harness,
                "denied",
                "thread_allow_expired",
                outcome.tool_kind,
                "cancelled",
            );
        }

        match outcome.evaluation {
            PermissionEvaluation::Allowed {
                reason_code,
                outcome_json,
            } => {
                let _ = self.write_line(
                    &json!({ "jsonrpc": "2.0", "id": id, "result": outcome_json }).to_string(),
                );
                self.emit_permission_outcome(&execution_id, None, &title, "allowed", "completed");
                self.record_permission_decided(
                    &execution_id,
                    &thread_harness,
                    "allowed",
                    reason_code,
                    outcome.tool_kind,
                    "completed",
                );
            }
            PermissionEvaluation::Denied {
                reason_code,
                outcome_json,
            } => {
                let _ = self.write_line(
                    &json!({ "jsonrpc": "2.0", "id": id, "result": outcome_json }).to_string(),
                );
                self.emit_permission_outcome(&execution_id, None, &title, "denied", "cancelled");
                self.record_permission_decided(
                    &execution_id,
                    &thread_harness,
                    "denied",
                    reason_code,
                    outcome.tool_kind,
                    "cancelled",
                );
            }
            PermissionEvaluation::AskUser {
                reason_code,
                category,
                target,
                allow_thread_option,
                options_from_harness,
                options,
            } => {
                let request_id = uuid::Uuid::new_v4().simple().to_string();
                let (tx, rx) = mpsc::channel();
                let emit_options = options.clone();
                let timeout = {
                    let Ok(mut policy_state) = self.shared.lock_policy() else {
                        cancel_reply();
                        return;
                    };
                    let timeout = policy_state.permission_timeout;
                    policy_state.pending_permissions.insert(
                        request_id.clone(),
                        PendingPermissionEntry {
                            execution_id: execution_id.clone(),
                            harness: thread_harness.clone(),
                            tool_kind: outcome.tool_kind,
                            category,
                            title: title.clone(),
                            target: target.clone(),
                            reason_code,
                            allow_thread_option,
                            options_from_harness,
                            options,
                            sender: tx,
                        },
                    );
                    timeout
                };
                self.emit(json!({
                    "executionId": execution_id,
                    "kind": "permission_pending",
                    "requestId": request_id,
                    "title": title,
                    "category": category,
                    "target": target,
                    "reasonCode": reason_code,
                    "toolKind": outcome.tool_kind,
                    "allowThreadOption": allow_thread_option,
                    "options": emit_options,
                }));
                let runtime = Arc::clone(self);
                let tool_kind = outcome.tool_kind;
                std::thread::spawn(move || {
                    runtime.wait_for_permission_reply(
                        id,
                        request_id,
                        execution_id,
                        thread_harness,
                        tool_kind,
                        title,
                        captured_gen,
                        timeout,
                        rx,
                    );
                });
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn wait_for_permission_reply(
        &self,
        id: Value,
        request_id: String,
        execution_id: String,
        harness: String,
        tool_kind: &'static str,
        title: String,
        captured_gen: u64,
        timeout: Duration,
        rx: Receiver<PermissionResolution>,
    ) {
        let resolved = match rx.recv_timeout(timeout) {
            Ok(res) => Some(res),
            Err(RecvTimeoutError::Timeout) => {
                let Ok(mut policy_state) = self.shared.lock_policy() else {
                    return;
                };
                let removed = policy_state.pending_permissions.remove(&request_id);
                drop(policy_state);
                if removed.is_some() {
                    Some(PermissionResolution::Resolved {
                        outcome_json: json!({ "outcome": { "outcome": "cancelled" } }),
                        decision: "denied",
                        reason_code: "permission_timeout",
                    })
                } else {
                    rx.try_recv().ok()
                }
            }
            Err(RecvTimeoutError::Disconnected) => None,
        };
        let Some(resolution) = resolved else {
            return;
        };
        let Ok(rt) = self.shared.lock_runtime() else {
            return;
        };
        if rt.generation != captured_gen {
            return;
        }
        drop(rt);
        self.touch_turn_activity(&execution_id);
        match resolution {
            PermissionResolution::Resolved {
                outcome_json,
                decision,
                reason_code,
            } => {
                let status = if decision == "allowed" {
                    "completed"
                } else {
                    "cancelled"
                };
                let _ = self.write_line(
                    &json!({ "jsonrpc": "2.0", "id": id, "result": outcome_json }).to_string(),
                );
                self.emit_permission_outcome(
                    &execution_id,
                    Some(&request_id),
                    &title,
                    decision,
                    status,
                );
                self.record_permission_decided(
                    &execution_id,
                    &harness,
                    decision,
                    reason_code,
                    tool_kind,
                    status,
                );
            }
            PermissionResolution::Aborted => {
                let _ = self.write_line(
                    &json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "outcome": { "outcome": "cancelled" } }
                    })
                    .to_string(),
                );
                self.emit_permission_outcome(
                    &execution_id,
                    Some(&request_id),
                    &title,
                    "denied",
                    "cancelled",
                );
                self.record_permission_decided(
                    &execution_id,
                    &harness,
                    "denied",
                    "user_denied",
                    tool_kind,
                    "cancelled",
                );
            }
        }
    }

    fn emit_permission_outcome(
        &self,
        execution_id: &str,
        request_id: Option<&str>,
        title: &str,
        decision: &str,
        status: &str,
    ) {
        let mut payload = json!({
            "executionId": execution_id,
            "kind": "permission",
            "title": clip(title, 80),
            "decision": decision,
            "status": status,
        });
        if let (Some(req_id), Some(obj)) = (request_id, payload.as_object_mut()) {
            obj.insert("requestId".into(), json!(req_id));
        }
        self.emit(payload);
    }

    fn record_permission_decided(
        &self,
        execution_id: &str,
        harness: &str,
        decision: &str,
        reason_code: &str,
        tool_kind: &str,
        status: &str,
    ) {
        self.record(
            execution_id,
            "permission_decided",
            json!({
                "label": "Permission decided",
                "harness": harness,
                "decision": decision,
                "reasonCode": reason_code,
                "toolKind": tool_kind,
                "status": status,
            }),
        );
    }

    fn fail(&self, reason: &str) {
        if let Ok(mut rt) = self.shared.lock_runtime() {
            rt.meta.ready = false;
            rt.meta.reason = Some(reason.to_string());
            rt.meta.error_code = None;
            rt.meta.error_message = None;
            if reason == "auth_required" {
                let kind = rt.meta.harness.clone();
                rt.observed_auth.insert(kind, false);
            }
        }
        self.stop_child(Duration::from_secs(2));
    }

    pub(in crate::acp) fn fail_with_rpc(&self, err: &RpcError) {
        if let Ok(mut rt) = self.shared.lock_runtime() {
            rt.meta.ready = false;
            rt.meta.reason = Some(err.reason.clone());
            rt.meta.error_code = err.code;
            rt.meta.error_message = err.message.clone();
            if err.reason == "auth_required" {
                let kind = rt.meta.harness.clone();
                rt.observed_auth.insert(kind, false);
            }
        }
        self.stop_child(Duration::from_secs(2));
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

    fn arm_grok_watchdog(self: &Arc<Self>, execution_id: &str, acp_session_id: &str) {
        let (token, captured_gen, timeout) = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return;
            };
            if let Some(existing) = rt.grok_watchdogs.get_mut(execution_id) {
                existing.last_activity_at = Instant::now();
                return;
            }
            let token = rt.next_watchdog_token;
            rt.next_watchdog_token = rt.next_watchdog_token.saturating_add(1);
            rt.grok_watchdogs.insert(
                execution_id.to_string(),
                GrokWatchdogState {
                    armed_token: token,
                    last_activity_at: Instant::now(),
                },
            );
            (token, rt.generation, rt.grok_watchdog_timeout)
        };
        let exec_id = execution_id.to_string();
        let acp_sid = acp_session_id.to_string();
        let runtime = Arc::clone(self);
        std::thread::spawn(move || {
            loop {
                let sleep_for = {
                    let Ok(mut rt) = runtime.shared.lock_runtime() else {
                        return;
                    };
                    if rt.generation != captured_gen {
                        return;
                    }
                    let Some(entry) = rt.grok_watchdogs.get(&exec_id) else {
                        return;
                    };
                    if entry.armed_token != token {
                        return;
                    }
                    let elapsed = Instant::now().saturating_duration_since(entry.last_activity_at);
                    if elapsed >= timeout {
                        rt.grok_watchdogs.remove(&exec_id);
                        drop(rt);
                        runtime.fire_grok_permission_watchdog(&exec_id, &acp_sid, captured_gen);
                        return;
                    }
                    (timeout - elapsed).min(Duration::from_millis(250))
                };
                std::thread::sleep(sleep_for);
            }
        });
    }

    fn touch_grok_watchdog(&self, execution_id: &str) {
        let Ok(mut rt) = self.shared.lock_runtime() else {
            return;
        };
        if let Some(entry) = rt.grok_watchdogs.get_mut(execution_id) {
            entry.last_activity_at = Instant::now();
        }
    }

    pub(in crate::acp) fn disarm_grok_watchdog(&self, execution_id: &str) {
        if let Ok(mut rt) = self.shared.lock_runtime() {
            rt.grok_watchdogs.remove(execution_id);
        }
    }

    fn fire_grok_permission_watchdog(
        &self,
        execution_id: &str,
        acp_session_id: &str,
        captured_gen: u64,
    ) {
        let pending_rpc = {
            // Lock order: 1. runtime -> 2. policy.
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return;
            };
            if rt.generation != captured_gen {
                return;
            }
            {
                let Ok(policy_state) = self.shared.lock_policy() else {
                    return;
                };
                let has_pending_permission = policy_state
                    .pending_permissions
                    .values()
                    .any(|entry| entry.execution_id == execution_id);
                if has_pending_permission {
                    return;
                }
            }
            let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|thread| thread.execution_id == execution_id)
            else {
                return;
            };
            if thread.harness != "grok-build" || thread.watchdog_tripped {
                return;
            }
            if thread.thinking_active {
                if let Some(started) = thread.thinking_started_at.take() {
                    thread.thinking_ms = thread
                        .thinking_ms
                        .saturating_add(started.elapsed().as_millis() as u64);
                }
                thread.thinking_active = false;
            }
            thread.status = "interrupted".into();
            thread.watchdog_tripped = true;
            let rpc_id = thread.active_prompt_rpc_id.take();
            rpc_id.and_then(|id| rt.pending.remove(&id).map(|sender| (id, sender)))
        };
        if let Some((id, sender)) = pending_rpc {
            let _ = sender.send(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32000, "message": "grok_not_honoring_permissions" }
            }));
        }
        let _ = self.notify("session/cancel", json!({ "sessionId": acp_session_id }));
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": "interrupted",
            "text": "grok_not_honoring_permissions",
        }));
        self.record(
            execution_id,
            "turn_cancelled",
            json!({
                "label": "Turn cancelled",
                "status": "cancelled",
                "outcome": "blocked",
                "reasonCode": "grok_not_honoring_permissions",
                "harness": "grok-build",
            }),
        );
    }

    pub(in crate::acp) fn handle_xai_prompt_complete(&self, params: &Value) {
        let session_id = params
            .get("sessionId")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let stop_reason = params
            .get("stopReason")
            .and_then(|value| value.as_str())
            .unwrap_or("end_turn")
            .trim()
            .to_ascii_lowercase();
        let (execution_id, status_to_emit) = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return;
            };
            let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|thread| thread.acp_session_id == session_id)
            else {
                return;
            };
            thread.pending_stop_reason = Some(stop_reason.clone());
            thread.unconsumed_user_prompt = None;
            if thread.thinking_active {
                if let Some(started) = thread.thinking_started_at.take() {
                    thread.thinking_ms = thread
                        .thinking_ms
                        .saturating_add(started.elapsed().as_millis() as u64);
                }
                thread.thinking_active = false;
            }
            if !thread.watchdog_tripped {
                thread.status = if stop_reason == "cancelled" {
                    "interrupted".into()
                } else if thread.status == "idle" {
                    "idle".into()
                } else {
                    "waiting".into()
                };
            }
            let exec_id = thread.execution_id.clone();
            let status = thread.status.clone();
            rt.grok_watchdogs.remove(&exec_id);
            (exec_id, status)
        };
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": status_to_emit,
        }));
    }

    pub(in crate::acp) fn handle_xai_queue_changed(&self, params: &Value) {
        let session_id = params
            .get("sessionId")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let queued_count = params
            .get("queuedCount")
            .or_else(|| params.get("count"))
            .or_else(|| params.get("length"))
            .and_then(|value| value.as_u64())
            .map(|n| (n as usize).min(64))
            .or_else(|| {
                params
                    .get("queue")
                    .or_else(|| params.get("entries"))
                    .or_else(|| params.get("items"))
                    .or_else(|| params.get("queuedPrompts"))
                    .and_then(|value| value.as_array())
                    .map(|items| items.len().min(64))
            })
            .unwrap_or(0);
        let (execution_id, status) = {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return;
            };
            let Some(thread) = rt
                .threads
                .iter_mut()
                .find(|thread| thread.acp_session_id == session_id)
            else {
                return;
            };
            thread.queued_prompts = queued_count;
            let exec_id = thread.execution_id.clone();
            let status = thread.status.clone();
            if let Some(entry) = rt.grok_watchdogs.get_mut(&exec_id) {
                entry.last_activity_at = Instant::now();
            }
            touch_turn_activity_in_rt(&mut rt, &exec_id);
            (exec_id, status)
        };
        self.emit(json!({
            "executionId": execution_id,
            "kind": "status",
            "status": status,
            "text": format!("queued:{queued_count}"),
        }));
    }

    pub(in crate::acp) fn handle_xai_sessions_changed(&self, params: &Value) {
        let entries = params
            .get("upserted")
            .or_else(|| params.get("sessions"))
            .and_then(|value| value.as_array())
            .cloned()
            .unwrap_or_default();
        if entries.is_empty() {
            return;
        }
        let mut emits: Vec<Value> = Vec::new();
        let mut touch_ids: Vec<String> = Vec::new();
        let mut disarm_ids: Vec<String> = Vec::new();
        {
            let Ok(mut rt) = self.shared.lock_runtime() else {
                return;
            };
            for entry in entries.iter().take(16) {
                let entry_sid = entry
                    .get("sessionId")
                    .or_else(|| entry.get("id"))
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if entry_sid.is_empty() {
                    continue;
                }
                let Some(thread) = rt
                    .threads
                    .iter_mut()
                    .find(|thread| thread.acp_session_id == entry_sid)
                else {
                    continue;
                };
                touch_ids.push(thread.execution_id.clone());
                if let Some(title) = entry
                    .get("title")
                    .or_else(|| entry.get("name"))
                    .and_then(|value| value.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    thread.title = clip(title, 80);
                    emits.push(json!({
                        "executionId": thread.execution_id,
                        "kind": "title",
                        "title": thread.title,
                    }));
                }
                if let Some(model) = entry
                    .get("model")
                    .or_else(|| entry.get("modelId"))
                    .or_else(|| entry.pointer("/_meta/modelId"))
                    .and_then(|value| value.as_str())
                    .map(str::trim)
                    .filter(|s| {
                        !s.is_empty()
                            && s.len() <= 120
                            && !s.chars().any(|c| c.is_whitespace() || c.is_control())
                    })
                {
                    for opt in &mut thread.config_options {
                        if opt.id == "model" || opt.category == "model" {
                            opt.current_value = Some(model.to_string());
                        }
                    }
                    emits.push(json!({
                        "executionId": thread.execution_id,
                        "kind": "model",
                        "text": model,
                        "status": thread.status,
                    }));
                }
                if let Some(activity) = entry
                    .get("activity")
                    .or_else(|| entry.get("state"))
                    .or_else(|| entry.get("status"))
                    .and_then(|value| value.as_str())
                    .map(|s| s.trim().to_ascii_lowercase())
                    && !thread.watchdog_tripped {
                        let mapped = match activity.as_str() {
                            "idle" => Some("idle"),
                            "waiting" | "ready" => Some("waiting"),
                            "running" | "busy" | "in_progress" | "active" => Some("running"),
                            "cancelled" | "interrupted" => Some("interrupted"),
                            _ => None,
                        };
                        if let Some(next_status) = mapped {
                            if next_status != "running" {
                                disarm_ids.push(thread.execution_id.clone());
                                if thread.thinking_active {
                                    if let Some(started) = thread.thinking_started_at.take() {
                                        thread.thinking_ms = thread
                                            .thinking_ms
                                            .saturating_add(started.elapsed().as_millis() as u64);
                                    }
                                    thread.thinking_active = false;
                                }
                            }
                            thread.status = next_status.into();
                            emits.push(json!({
                                "executionId": thread.execution_id,
                                "kind": "status",
                                "status": thread.status,
                            }));
                        }
                    }
            }
            for id in touch_ids {
                if let Some(entry) = rt.grok_watchdogs.get_mut(&id) {
                    entry.last_activity_at = Instant::now();
                }
                touch_turn_activity_in_rt(&mut rt, &id);
            }
            for id in disarm_ids {
                rt.grok_watchdogs.remove(&id);
            }
        }
        for payload in emits {
            self.emit(payload);
        }
    }

    pub(in crate::acp) fn apply_update(self: &Arc<Self>, session_id: &str, update: &Value) {
        let kind = update
            .get("sessionUpdate")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let Ok(mut rt) = self.shared.lock_runtime() else {
            return;
        };
        let cwd = rt.meta.cwd.clone();
        let Some(thread_idx) = rt
            .threads
            .iter()
            .position(|thread| thread.acp_session_id == session_id)
        else {
            return;
        };
        let execution_id = rt.threads[thread_idx].execution_id.clone();
        let thread_harness = rt.threads[thread_idx].harness.clone();
        let loading_session = rt.threads[thread_idx].loading_session;
        if !allow_and_touch_session_update(&mut rt, &execution_id, loading_session, kind, update) {
            return;
        }
        if thread_harness == "agy"
            && !loading_session
            && matches!(
                kind,
                "agent_thought_chunk" | "tool_call" | "tool_call_update" | "plan"
            )
            && let Some(ts) = rt.turn_states.get_mut(&execution_id)
        {
            ts.agy_evidence.mark_activity();
        }
        let thread = &mut rt.threads[thread_idx];
        let skip_durable_record = driver_named(&thread.harness)
            .map(|driver| {
                HarnessDriver::is_replay_update(driver, update, thread.loading_session)
            })
            .unwrap_or(false);
        if thread.loading_session && session_load_replay_went_idle(update) {
            thread.loading_session = false;
        }
        match kind {
            "user_message_chunk" => {
                let text = update
                    .pointer("/content/text")
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if text.is_empty() || is_k5_context_echo(text) || is_continuity_handoff_echo(text) {
                    return;
                }
                let msg_id = extract_message_id(update);
                if msg_id.is_some() && thread.consumed_prompt_message_id == msg_id {
                    return;
                }
                let trimmed = text.trim();
                if let Some(expected) = thread.unconsumed_user_prompt.as_deref() {
                    if trimmed == expected {
                        if msg_id.is_some() {
                            thread.consumed_prompt_message_id = msg_id;
                        }
                        thread.unconsumed_user_prompt = None;
                        return;
                    }
                    if let Some(stripped) = expected.strip_prefix(text) {
                        let remainder = stripped.to_string();
                        if msg_id.is_some() {
                            thread.consumed_prompt_message_id = msg_id;
                        }
                        thread.unconsumed_user_prompt = if remainder.is_empty() {
                            None
                        } else {
                            Some(remainder)
                        };
                        return;
                    }
                }
                if thread
                    .messages
                    .last()
                    .is_some_and(|last| last.role == "user" && last.text == trimmed)
                {
                    if msg_id.is_some() {
                        thread.consumed_prompt_message_id = msg_id;
                    }
                    return;
                }
                let coalesces_existing = if let Some(ref mid) = msg_id {
                    thread
                        .messages
                        .iter()
                        .rev()
                        .any(|m| m.role == "user" && m.message_id.as_deref() == Some(mid.as_str()))
                } else {
                    thread.messages.last().is_some_and(|last| {
                        last.role == "user"
                            && last.message_id.is_none()
                            && last.turn_index == thread.turn_index
                            && last.text.chars().count() < TEXT_LIMIT
                    })
                };
                if !coalesces_existing {
                    thread.turn_index = thread.turn_index.saturating_add(1);
                }
                let msg_turn = push_message_with_id(
                    &mut thread.messages,
                    "user",
                    text,
                    msg_id.as_deref(),
                    thread.turn_index,
                );
                let mut payload = json!({
                    "executionId": execution_id,
                    "kind": "message",
                    "role": "user",
                    "text": text.chars().take(TEXT_LIMIT).collect::<String>(),
                    "status": thread.status,
                    "turnIndex": msg_turn,
                });
                if let (Some(mid), Some(obj)) = (msg_id, payload.as_object_mut()) {
                    obj.insert("messageId".into(), json!(mid));
                }
                drop(rt);
                self.emit(payload);
            }
            "agent_message_chunk" | "agent_thought_chunk" => {
                let text = update
                    .pointer("/content/text")
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if text.is_empty() {
                    return;
                }
                let msg_id = extract_message_id(update);
                if kind == "agent_message_chunk"
                    && update
                        .get("role")
                        .or_else(|| update.pointer("/content/role"))
                        .and_then(|value| value.as_str())
                        == Some("user")
                {
                    if is_k5_context_echo(text) || is_continuity_handoff_echo(text) {
                        return;
                    }
                    if msg_id.is_some() && thread.consumed_prompt_message_id == msg_id {
                        return;
                    }
                    if thread
                        .unconsumed_user_prompt
                        .as_deref()
                        .is_some_and(|expected| expected == text.trim())
                        || thread
                            .messages
                            .last()
                            .is_some_and(|last| last.role == "user" && last.text == text.trim())
                    {
                        if msg_id.is_some() {
                            thread.consumed_prompt_message_id = msg_id;
                        }
                        thread.unconsumed_user_prompt = None;
                        return;
                    }
                }
                if msg_id.is_some() && thread.consumed_prompt_message_id == msg_id {
                    return;
                }
                thread.unconsumed_user_prompt = None;
                let role = if kind == "agent_thought_chunk" {
                    if !thread.thinking_active {
                        thread.thinking_active = true;
                        thread.thinking_started_at = Some(Instant::now());
                    }
                    "thought"
                } else {
                    if thread.thinking_active {
                        if let Some(started) = thread.thinking_started_at.take() {
                            thread.thinking_ms = thread
                                .thinking_ms
                                .saturating_add(started.elapsed().as_millis() as u64);
                        }
                        thread.thinking_active = false;
                    }
                    "agent"
                };
                let msg_turn = push_message_with_id(
                    &mut thread.messages,
                    role,
                    text,
                    msg_id.as_deref(),
                    thread.turn_index,
                );
                if role == "agent" {
                    thread.agent_bytes = thread.agent_bytes.saturating_add(text.len());
                }
                let mut payload = json!({
                    "executionId": execution_id,
                    "kind": "message",
                    "role": role,
                    "text": text.chars().take(TEXT_LIMIT).collect::<String>(),
                    "status": thread.status,
                    "turnIndex": msg_turn,
                });
                if let (Some(mid), Some(obj)) = (msg_id.as_ref(), payload.as_object_mut()) {
                    obj.insert("messageId".into(), json!(mid));
                }
                if role == "agent"
                    && thread_harness == "agy"
                    && !loading_session
                    && let Some(ts) = rt.turn_states.get_mut(&execution_id)
                {
                    ts.agy_evidence
                        .record_agent_chunk(text, msg_id.as_deref());
                }
                drop(rt);
                self.disarm_grok_watchdog(&execution_id);
                self.emit(payload);
            }
            "tool_call" | "tool_call_update" => {
                if thread.thinking_active {
                    if let Some(started) = thread.thinking_started_at.take() {
                        thread.thinking_ms = thread
                            .thinking_ms
                            .saturating_add(started.elapsed().as_millis() as u64);
                    }
                    thread.thinking_active = false;
                }
                let merged =
                    merge_tool_call_update(&mut thread.tools, update, &cwd, thread.turn_index);
                let opened = merged.category == "read";
                let path = relative_location(update, &cwd);
                let file_status = if opened { "opened" } else { merged.status.as_str() };
                if let Some(path) = path.clone() {
                    if let Some(existing) = thread.files.iter_mut().find(|file| file.path == path) {
                        if existing.status != "opened" {
                            existing.status = file_status.to_string();
                        }
                    } else {
                        thread.files.push(FileRow {
                            path: path.clone(),
                            status: file_status.to_string(),
                        });
                    }
                    if merged.category == "read" {
                        if !thread.opened_files.iter().any(|file| file.path == path) {
                            thread.opened_files.push(FileRow {
                                path: path.clone(),
                                status: "opened".into(),
                            });
                        }
                    } else if merged.category == "write" {
                        if let Some(existing) = thread
                            .edited_files
                            .iter_mut()
                            .find(|file| file.path == path)
                        {
                            existing.status = merged.status.clone();
                        } else {
                            thread.edited_files.push(FileRow {
                                path: path.clone(),
                                status: merged.status.clone(),
                            });
                        }
                    }
                }
                let raw_kind_lower = merged.name.trim().to_ascii_lowercase();
                let mutating_or_exec = matches!(merged.category.as_str(), "write" | "command")
                    || matches!(
                        raw_kind_lower.as_str(),
                        "create" | "patch" | "replace" | "run" | "exec"
                    );
                let terminal_tool_status = is_terminal_tool_status(&merged.status);
                let any_active_mutating = thread.tools.iter().any(|tool| {
                    let t_name = tool.name.trim().to_ascii_lowercase();
                    !is_terminal_tool_status(&tool.status)
                        && (matches!(tool.category.as_str(), "write" | "command")
                            || matches!(
                                t_name.as_str(),
                                "create" | "patch" | "replace" | "run" | "exec"
                            ))
                });
                let watchdog_tripped = thread.watchdog_tripped;
                let tool_name = merged.name.clone();
                let file_path = path.clone();
                let edits_files = merged.category == "write";
                let status = merged.status.clone();
                let title = merged.title.clone();
                let payload = json!({
                    "executionId": execution_id,
                    "kind": "tool",
                    "toolId": merged.id,
                    "toolName": merged.name,
                    "toolCategory": merged.category,
                    "title": merged.title,
                    "status": merged.status,
                    "target": merged.target,
                    "path": path,
                    "opened": opened,
                    "diff": merged.diff,
                    "sha": merged.sha,
                    "turnIndex": merged.turn_index,
                });
                if thread_harness == "agy"
                    && !loading_session
                    && let Some(ts) = rt.turn_states.get_mut(&execution_id)
                {
                    ts.agy_evidence.record_tool_update(update, &status);
                }
                drop(rt);
                if thread_harness == "grok-build" && !watchdog_tripped {
                    if !terminal_tool_status && mutating_or_exec {
                        self.arm_grok_watchdog(&execution_id, session_id);
                    } else if terminal_tool_status && !any_active_mutating {
                        self.disarm_grok_watchdog(&execution_id);
                    } else if any_active_mutating {
                        self.touch_grok_watchdog(&execution_id);
                    }
                }
                self.emit(payload);
                if !skip_durable_record && (status == "completed" || status == "failed") {
                    self.record(
                        &execution_id,
                        "tool_completed",
                        json!({
                            "label": clip(&title, 60),
                            "toolName": tool_name,
                            "outcome": if status == "completed" { "succeeded" } else { "failed" },
                            "status": "completed",
                            "harness": thread_harness,
                        }),
                    );
                    if edits_files
                        && let Some(path) = file_path {
                            self.record(
                                &execution_id,
                                "file_changed",
                                json!({
                                    "label": "File edit",
                                    "path": path,
                                    "status": "completed",
                                    "harness": thread_harness,
                                }),
                            );
                        }
                }
            }
            "state_update" => {
                let state = update
                    .get("state")
                    .and_then(|value| value.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                let stop_reason = update
                    .get("stopReason")
                    .or_else(|| update.pointer("/_meta/stopReason"))
                    .and_then(|value| value.as_str())
                    .map(|s| s.trim().to_ascii_lowercase());
                let model_id = update
                    .pointer("/_meta/modelId")
                    .or_else(|| update.get("modelId"))
                    .and_then(|value| value.as_str())
                    .map(str::trim)
                    .filter(|s| {
                        !s.is_empty()
                            && s.len() <= 120
                            && !s.chars().any(|c| c.is_whitespace() || c.is_control())
                    })
                    .map(str::to_string);
                if let Some(ref reason) = stop_reason {
                    thread.pending_stop_reason = Some(reason.clone());
                }
                if !thread.watchdog_tripped {
                    let next_status = if stop_reason.as_deref() == Some("cancelled")
                        || state == "cancelled"
                    {
                        Some("interrupted")
                    } else {
                        match state.as_str() {
                            "idle" => Some("idle"),
                            "waiting" => Some("waiting"),
                            "running" | "in_progress" | "active" | "streaming" => Some("running"),
                            _ => stop_reason.as_deref().map(|_| "waiting"),
                        }
                    };
                    if let Some(next_status) = next_status {
                        if next_status != "running" {
                            thread.unconsumed_user_prompt = None;
                            if thread.thinking_active {
                                if let Some(started) = thread.thinking_started_at.take() {
                                    thread.thinking_ms = thread
                                        .thinking_ms
                                        .saturating_add(started.elapsed().as_millis() as u64);
                                }
                                thread.thinking_active = false;
                            }
                        }
                        thread.status = next_status.into();
                    }
                }
                if let Some(ref mid) = model_id {
                    for opt in &mut thread.config_options {
                        if opt.id == "model" || opt.category == "model" {
                            opt.current_value = Some(mid.clone());
                        }
                    }
                }
                let final_status = thread.status.clone();
                drop(rt);
                if final_status != "running" {
                    self.disarm_grok_watchdog(&execution_id);
                }
                if let Some(mid) = model_id {
                    self.emit(json!({
                        "executionId": execution_id,
                        "kind": "model",
                        "text": mid,
                        "status": final_status,
                    }));
                }
                self.emit(json!({
                    "executionId": execution_id,
                    "kind": "status",
                    "status": final_status,
                }));
            }
            "plan" => {
                let entries = update
                    .get("entries")
                    .and_then(|value| value.as_array())
                    .cloned()
                    .unwrap_or_default();
                thread.plan = entries
                    .iter()
                    .take(12)
                    .filter_map(|entry| {
                        let title = entry.get("content").and_then(|value| value.as_str())?;
                        let status = entry
                            .get("status")
                            .and_then(|value| value.as_str())
                            .unwrap_or("pending");
                        Some(PlanRow {
                            title: clip(title, 80),
                            status: status.to_string(),
                        })
                    })
                    .collect();
                let step_count = thread.plan.len();
                let payload = json!({
                    "executionId": execution_id,
                    "kind": "plan",
                    "entries": thread.plan,
                    "status": thread.status,
                });
                drop(rt);
                self.emit(payload);
                if skip_durable_record {
                    return;
                }
                self.record(
                    &execution_id,
                    "plan_updated",
                    json!({
                        "label": "Plan updated",
                        "status": "running",
                        "stepCount": step_count,
                        "harness": thread_harness,
                    }),
                );
            }
            "session_info_update" => {
                let title = update
                    .get("title")
                    .or_else(|| update.get("name"))
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if !title.is_empty() {
                    thread.title = clip(title, 80);
                    let payload = json!({
                        "executionId": execution_id,
                        "kind": "title",
                        "title": thread.title,
                    });
                    drop(rt);
                    self.emit(payload);
                    if !skip_durable_record {
                        self.persist_thread_index_row(&execution_id);
                    }
                }
            }
            "usage_update" => {
                let used = update
                    .get("used")
                    .or_else(|| update.get("usedTokens"))
                    .and_then(|value| value.as_u64());
                let size = update
                    .get("size")
                    .or_else(|| update.get("limit"))
                    .and_then(|value| value.as_u64());
                if let (Some(used), Some(size)) = (used, size) {
                    thread.usage = format!("{used}/{size}");
                    let payload = json!({
                        "executionId": execution_id,
                        "kind": "usage",
                        "text": thread.usage,
                    });
                    drop(rt);
                    self.emit(payload);
                }
            }
            "config_option_update" => {
                let mut changed = false;
                if let Some(arr) = update.get("configOptions").and_then(Value::as_array) {
                    let parsed: Vec<ConfigOptionDto> = arr
                        .iter()
                        .take(16)
                        .filter_map(parse_config_option_dto)
                        .collect();
                    if !parsed.is_empty() {
                        thread.config_options = parsed;
                        changed = true;
                    }
                } else if let Some(config_id) = update
                    .get("configId")
                    .or_else(|| update.get("id"))
                    .and_then(Value::as_str)
                    .filter(|value| usable_id(value))
                {
                    let next_value = update
                        .get("currentValue")
                        .or_else(|| update.get("value"))
                        .and_then(Value::as_str)
                        .filter(|value| config_option_value_ok(value))
                        .map(str::to_string);
                    let next_choices: Option<Vec<ConfigOptionChoiceDto>> =
                        update.get("options").and_then(Value::as_array).map(|items| {
                            items
                                .iter()
                                .take(64)
                                .filter_map(parse_config_option_choice)
                                .collect()
                        });
                    if let Some(existing) =
                        thread.config_options.iter_mut().find(|opt| opt.id == config_id)
                    {
                        if let Some(val) = next_value {
                            existing.current_value = Some(val);
                            changed = true;
                        }
                        if let Some(choices) = next_choices {
                            existing.options = choices;
                            changed = true;
                        }
                    } else if let Some(parsed) = parse_config_option_dto(update) {
                        thread.config_options.push(parsed);
                        changed = true;
                    }
                }
                if changed {
                    let raw_snapshot = thread.config_options.clone();
                    let status = thread.status.clone();
                    drop(rt);
                    let normalized =
                        self.normalize_options_for_harness(&thread_harness, &raw_snapshot);
                    if let Ok(mut rt) = self.shared.lock_runtime()
                        && let Some(t) = rt
                            .threads
                            .iter_mut()
                            .find(|t| t.execution_id == execution_id)
                        {
                            t.config_options = normalized.clone();
                        }
                    self.emit_config_options(&execution_id, &normalized, &status);
                }
            }
            "current_mode_update" => {
                if let Some(mode_id) = update
                    .get("currentModeId")
                    .or_else(|| update.get("modeId"))
                    .and_then(Value::as_str)
                    .filter(|value| config_option_value_ok(value))
                {
                    let mut changed = false;
                    if let Some(opt) = thread.config_options.iter_mut().find(|opt| opt.id == "mode")
                    {
                        opt.current_value = Some(mode_id.to_string());
                        changed = true;
                    }
                    if changed {
                        let snapshot = thread.config_options.clone();
                        let status = thread.status.clone();
                        drop(rt);
                        self.emit_config_options(&execution_id, &snapshot, &status);
                    }
                }
            }
            _ => {}
        }
    }

    pub(in crate::acp) fn record(&self, execution_id: &str, activity: &str, body: Value) {
        let Ok(rt) = self.shared.lock_runtime() else {
            return;
        };
        let token = rt.meta.session_token.clone();
        drop(rt);
        let observation_id = uuid::Uuid::new_v4().simple().to_string();
        let payload = build_record_body(execution_id, activity, &observation_id, body);
        #[cfg(test)]
        {
            if let Ok(mut recorded) = self.shared.recorded_for_test.lock() {
                recorded.push(payload.clone());
            }
        }
        if token.is_empty() {
            return;
        }
        let Ok(text) = serde_json::to_string(&payload) else {
            return;
        };
        let _ = self.admission_authority().post_acp_activity(&token, &text);
    }

    pub(in crate::acp) fn emit(&self, payload: Value) {
        #[cfg(test)]
        {
            if let Ok(mut emitted) = self.shared.emitted_for_test.lock() {
                emitted.push(payload.clone());
            }
        }
        let app = self
            .shared
            .lock_runtime()
            .ok()
            .and_then(|rt| rt.app.clone());
        if let Some(app) = app {
            let _ = app.emit_to(OPERATOR, "nous://acp", payload);
        }
    }

    #[allow(dead_code)]
    pub(in crate::acp) fn execution_for_session(&self, session_id: &str) -> Option<String> {
        let Ok(rt) = self.shared.lock_runtime() else {
            return None;
        };
        rt.threads
            .iter()
            .find(|thread| thread.acp_session_id == session_id)
            .map(|thread| thread.execution_id.clone())
    }
}

pub(in crate::acp) fn build_record_body(
    execution_id: &str,
    activity: &str,
    observation_id: &str,
    mut body: Value,
) -> Value {
    if let Some(object) = body.as_object_mut() {
        object.insert("executionId".into(), json!(execution_id));
        object.insert("activity".into(), json!(activity));
        object.insert("observationId".into(), json!(observation_id));
    }
    body
}

#[cfg(test)]
mod tests;
