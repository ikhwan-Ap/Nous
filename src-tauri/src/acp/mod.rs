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

pub(crate) mod catalog_and_options;
pub(crate) mod child_transport;
pub(crate) mod cli_discovery;
pub mod commands;
pub mod context_bridge;
pub(crate) mod continue_thread;
pub(crate) mod fallback;
pub(crate) mod handoff_capsule;
pub(crate) mod integrations;
pub(crate) mod permission_broker;
pub mod permissions;
pub(crate) mod process_tree;
pub(crate) mod protocol;
pub mod provider_env;
pub(crate) mod resume;
pub(crate) mod session_lifecycle;
pub(crate) mod session_recovery;
pub mod stderr_ring;
pub mod thread_index;
pub(crate) mod turn_settlement;
pub mod turn_watchdog;
pub mod types;
pub(crate) mod update_stream;
pub mod workspace_cwd;

pub use child_transport::{ACP_STARTUP_REQUEST_TIMEOUT, MAX_ACP_STDOUT_LINE_BYTES};
pub use continue_thread::{
    contains_reserved_host_context_delimiter, is_continuity_handoff_echo,
    CONTINUITY_HANDOFF_FOOTER, CONTINUITY_HANDOFF_HEADER, MAX_CONTINUITY_HANDOFF_BYTES,
};
pub use fallback::FALLBACK_REPLAY_CONFIRM_TIMEOUT;
pub use handoff_capsule::HandoffContextSummaryDto;
pub use integrations::grok::xai_ext::GROK_PERMISSION_WATCHDOG_SECS;
pub use turn_settlement::MAX_QUEUED_FOLLOWUPS;
pub use turn_watchdog::{
    SystemTurnClock, TurnClock, TurnWatchdogConfig, DEFAULT_CANCEL_WAIT_TIMEOUT,
    DEFAULT_TURN_IDLE_TIMEOUT, DEFAULT_WATCHDOG_POLL_INTERVAL, REASON_HARNESS_KILLED_AFTER_CANCEL,
    REASON_TURN_IDLE_TIMEOUT, REASON_TURN_MAX_DURATION_EXCEEDED,
};
pub use types::{
    AcpReply, ConfigOptionChoiceDto, ConfigOptionDto, FileRow, HarnessCard, HarnessReadinessEntry,
    Message, ModelChoice, ModelState, PlanRow, ThreadSnapshot, ToolRow,
};
pub use workspace_cwd::{WorkspaceCwdDto, WorkspaceCwdError, WorkspaceCwdSource};

pub(in crate::acp) use catalog_and_options::initial_model_for_harness;
#[cfg(test)]
pub(in crate::acp) use child_transport::{
    init_advertises_session_resume, read_bounded_acp_line,
};
#[cfg(test)]
pub(in crate::acp) use continue_thread::{
    build_continuity_handoff_block, continuity_record_label, sanitize_handoff_token,
};
pub(in crate::acp) use integrations::antigravity::agy_missing_non_claude_default;
pub(in crate::acp) use resume::session_load_replay_went_idle;
#[cfg(test)]
pub(in crate::acp) use session_lifecycle::PROMPT_LIMIT;
pub(in crate::acp) use types::{
    config_option_value_ok, parse_config_option_dto, parse_session_config_options, usable_id,
    BoundedLineOutcome, BoundedToolFact, ContinuityHandoffMetadata, GrokWatchdogState, Meta,
    PendingFallbackReplayEntry, ReapOutcome, Thread, ThreadFallbackState, TranscriptHold,
};
#[cfg(test)]
pub(in crate::acp) use update_stream::build_record_body;

use crate::endpoint::LocalAdmissionAuthority;
#[cfg(test)]
use crate::keychain::InMemoryKeychain;
use crate::keychain::KeychainBackend;
#[cfg(not(test))]
use crate::keychain::OsKeychain;
#[cfg(test)]
use crate::settings_store::{GlobalSettings, ProviderSettings};
use crate::settings_store::{
    is_valid_project_id, resolve_effective_settings, AuthMode, SettingsStore,
};
use context_bridge::K5_START_CONTEXT_TIMEOUT;
use integrations::initial_kind;
#[cfg(test)]
use integrations::{AuthChoice, HarnessDriver};
#[cfg(test)]
use permissions::evaluate_permission;
use permissions::{
    PendingPermissionEntry, PermissionPolicy, ThreadGrantMap, PERMISSION_PROMPT_TIMEOUT,
};
#[cfg(test)]
use protocol::push_message;
use protocol::RpcError;
#[cfg(test)]
use provider_env::HarnessPolicy;
use provider_env::ActiveSource;
#[cfg(test)]
use serde_json::json;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
#[cfg(test)]
use std::io::{BufRead, BufReader, Read};
#[cfg(test)]
use std::path::Path;
use std::path::PathBuf;
#[cfg(test)]
use std::process::{Command, Stdio};
use std::process::Child;
#[cfg(test)]
use std::sync::atomic::{AtomicUsize, Ordering};
#[cfg(test)]
use std::sync::mpsc;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use stderr_ring::StderrRing;
use tauri::AppHandle;
#[cfg(test)]
use thread_index::{
    compute_cwd_digest, now_iso8601_utc, safe_persisted_thread_title, ResumableThreadRow,
};
use thread_index::ThreadIndexStore;
#[cfg(test)]
use turn_watchdog::allow_and_touch_session_update;
use turn_watchdog::ThreadTurnState;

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

pub(in crate::acp) fn harness_cwd(settings_store: &SettingsStore, project_id: Option<&str>) -> PathBuf {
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

    pub fn bind_app(self: &Arc<Self>, app: AppHandle) {
        if self.shared.is_poisoned() {
            return;
        }
        if let Ok(mut rt) = self.shared.lock_runtime() {
            rt.app = Some(app);
        }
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

    pub(in crate::acp) fn k5_authority(&self) -> LocalAdmissionAuthority {
        self.admission_authority()
    }

    pub(in crate::acp) fn fail(&self, reason: &str) {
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
}

#[cfg(test)]
mod tests;
