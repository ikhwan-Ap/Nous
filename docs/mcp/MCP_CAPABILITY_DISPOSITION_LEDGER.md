# MCP Capability Disposition Ledger

**Status:** Task 0 (P0 contract freeze) deliverable. Non-normative until PM ratification per
`docs/plans/contracts/*` (Task 0). This document does not change runtime, schemas, or code.

**Source of truth:**
- Tool inventory: `architecture/src/mcp/tool-schemas.ts` (`TOOLS`, `SOFT_DEPRECATED_TOOLS`, `REGISTERED_TOOL_COUNT`).
- Disposition mapping: `architecture/src/lib/lifecycle/contracts.ts` (`MAPPING`, `buildCapabilityDispositionLedger`).
- Ratifying plan: Task 6, "MCP Capability Convergence to 12 Neutral Facades" (`snug-booping-sundae.md`).

## 1. Current reality (P0 — unchanged)

- **Runtime tool count today: 74**, exported as `REGISTERED_TOOL_COUNT` from `tool-schemas.ts`. Nothing in
  this document adds, removes, hides, or renames a registered tool.
- **Soft-deprecated today: 23**, listed in `SOFT_DEPRECATED_TOOLS`. Soft-deprecated tools remain registered
  and callable; they carry `_meta['hermes/softDeprecated']=true`, an audience hint
  (`power_user` or `pm_only`), and a description prefix steering default agents toward a preferred tool.
  They are not hidden and not aliased in P0.
- P0 makes **no runtime change**. `mcp-server.ts`'s dispatch switch, `tool-schemas.ts`, `tool-handlers.ts`,
  and `.claude/settings.json` are unmodified by this document or by Task 0.
- This ledger is generated *from* `contracts.ts`/`tool-schemas.ts`, not the other way around — if the two
  drift, the code is authoritative and this document is stale until regenerated
  (see `architecture/src/lib/__tests__/lifecycle-contracts.test.ts` for the drift guard).

## 2. Target state (Release A, not yet built)

Task 6 defines the **eventual** default public surface as exactly **12 neutral facades**:

`route_request`, `authorize_action`, `workspace`, `authority`, `answer_guard`, `repo`, `graph`, `evidence`,
`memory`, `orchestrate`, `submit_result`, `job_status`.

This count is a target derived from capability/trust boundaries (one authority boundary + one data family
per facade), not a number frozen independently of the 74-tool audit. Reaching it requires Release A
(facades + compatibility aliases) and Release B (alias removal after a clean release — see §5). None of
that work is authorized by this document.

## 3. Disposition classes

| Disposition | Meaning | Who owns the replacement |
|---|---|---|
| `MODE_MERGED` | Absorbed into one of the 12 neutral facades as a mode/parameter. Legacy name becomes a one-release deprecated alias. | `core` |
| `HOOK_EVENT` | Replaced by a deterministic lifecycle hook (Task 1/2 event projector), not a caller-invoked tool. | `hook` |
| `WORKER_JOB` | Stays a background/worker-lane capability behind `orchestrate`/`job_status`; not a Claude Code default agent tool. | `worker` |
| `HOST_NATIVE` | Claude Code (or a future host) already owns this capability natively; Hermes hides the MCP wrapper and lets the host-native path take over. | `host` |
| `POWER_USER` | Stays MCP-registered but hidden from default `tools/list`; PM- or power-user-only, explicit opt-in required. | `pm` |
| `CORE_INTERNAL` | Becomes an internal module called by a facade/core path; no longer a directly caller-facing tool. | `core` |
| `OPTIONAL_ADAPTER` | Browser/task read-only query tools with no current default caller; drop candidate once no-caller evidence is confirmed, replaced by the host browser adapter. | `host` |
| `REMOVED` | Not used by any of the current 74 — reserved for future ledger rows only. | — |

**Hooks vs. workers vs. host-native vs. power-user vs. drop, in one line each:**
- **Hook** = the action becomes an automatic side effect of a lifecycle event (e.g. answer critique feeding
  memory), never a tool an agent chooses to call.
- **Worker** = still an explicit, user/PM-triggered background job, but only reachable through
  `orchestrate`/`job_status`, not as its own top-level tool name.
- **Host-native** = Claude Code (the reference host) already has this capability (browser control, task
  bookkeeping, model capability declaration, context compaction); Hermes's MCP wrapper is redundant for
  that host and is hidden, while the underlying HTTP/library code keeps serving non-MCP callers.
- **Power-user** = the capability is real and stays reachable, but it is PM-gated or advanced-use-only and
  is deliberately excluded from the default 12-facade surface (`compatibility: hidden_power_user`).
- **Drop** = removal is scheduled only after one-release alias exposure plus caller/replacement evidence
  (§5); nothing is dropped by this document.

## 4. Complete disposition of the current 74 tools

Every one of the 74 names in `TOOLS` appears exactly once below. `Compat.` column: `alias` =
`one_release_alias` (compatibility alias for exactly one release after its replacement passes caller/test
parity), `hidden` = `hidden_power_user` (stays registered, excluded from default `tools/list`), `internal`
= `internal_now` (already effectively internal, no external caller contract to preserve).
`Soft-dep.` marks membership in today's `SOFT_DEPRECATED_TOOLS` (23 tools).

### 4.1 Merge to neutral facade (`MODE_MERGED`) — one-release alias

| Tool | Replacement facade | Owner | Compat. | Soft-dep. today | Removal gate (Release B) |
|---|---|---|---|---|---|
| `detect_signal` | `route_request` | core | alias | no | alias parity tests pass + zero unknown callers for one clean release |
| `classify_project_context` | `route_request` | core | alias | no | same |
| `reconcile_high_risk` | `route_request` | core | alias | no | same |
| `action_gate` | `authorize_action` | core | alias | no | same |
| `mission_boundary_check` | `authorize_action` | core | alias | no | same |
| `runtime_state` | `authorize_action` | core | alias | no | same |
| `project_brief` | `workspace` | core | alias | no | same |
| `task_index` | `workspace` | core | alias | no | same |
| `list_briefs` | `workspace` | core | alias | no | same |
| `project_ensure` | `workspace` | core | alias | no | same |
| `quiet_decision_lookup` | `authority` | core | alias | no | same |
| `governance_memory_search` | `authority` | core | alias | no | same |
| `critique_answer` | `answer_guard` | core | alias | no | anti-halu mandatory — see §6, gate below |
| `retrieval_failure_message` | `answer_guard` | core | alias | no | anti-halu mandatory — see §6, gate below |
| `repo_status` | `repo` | core | alias | no | alias parity tests pass + zero unknown callers for one clean release |
| `repo_diff_stat` | `repo` | core | alias | no | same |
| `repo_diff_files` | `repo` | core | alias | no | same |
| `repo_diff_hunks` | `repo` | core | alias | no | same |
| `repo_show_commit` | `repo` | core | alias | no | same |
| `repo_recent_commits` | `repo` | core | alias | no | same |
| `repo_read_file` | `repo` | core | alias | no | same |
| `repo_search` | `repo` | core | alias | no | same |
| `graphify_status` | `graph` | core | alias | no | same |
| `graphify_query` | `graph` | core | alias | no | same |
| `code_index_summary` | `graph` | core | alias | no | redundant read aggregator — drop-after-alias (§4.4) |
| `evidence_inspect` | `evidence` | core | alias | no | alias parity tests pass + zero unknown callers for one clean release |
| `promote_to_evidence` | `evidence` | core | alias | no | same |
| `memory_recall` | `memory` | core | alias | no | same |
| `memory_status` | `memory` | core | alias | no | same |
| `memory_checkpoint` | `memory` | core | alias | no | same |
| `composer_chain` | `orchestrate` | core | alias | no | same |
| `parallel_composer_chain` | `orchestrate` | core | alias | no | same |
| `job_status` | `job_status` (facade itself) | core | alias | no | facade is the survivor, not deprecated |
| `parallel_composer_status` | `job_status` | core | alias | no | legacy poller — drop-after-alias (§4.4) |
| `cancel_composer_job` | `job_status` | core | alias | no | legacy poller — drop-after-alias (§4.4) |
| `executor_status` | `job_status` | core | alias | no | legacy poller — drop-after-alias (§4.4) |
| `executor_list` | `job_status` | core | alias | **yes** | legacy poller — drop-after-alias (§4.4) |
| `task_get` | `job_status` | core | alias | **yes** | legacy poller — drop-after-alias (§4.4) |
| `task_list` | `job_status` | core | alias | **yes** | legacy poller — drop-after-alias (§4.4) |

Caller evidence for this class: current default-agent routing (`AGENTS.md` §5, §14) is the caller record —
every name above is invoked today per those tables. Removal gate requires this active-caller list to go to
zero real (non-alias-metric) calls for one full release before Release B deletion.

### 4.2 Move behind hooks/core/workers — one-release alias only where a current explicit caller exists

| Tool | Disposition | Replacement | Owner | Compat. | Soft-dep. today | Caller evidence / removal gate |
|---|---|---|---|---|---|---|
| `record_answer_learning` | `HOOK_EVENT` | post-response/lifecycle candidate hook | hook | alias | no | Current explicit caller: none in default routing tables (not listed in AGENTS.md §14 quick-routing); becomes a lifecycle hook, never a direct default mutation. Gate: hook_parity_and_one_clean_release. |
| `memory_retain` | `HOOK_EVENT` | deterministic lifecycle/continuity hook | hook | alias | no | Current explicit caller: agent-invoked per `AGENTS.md` continuity policy. Gate: hook_parity_and_one_clean_release; `memory` facade stays explicit for recall/status/checkpoint. |
| `compose_context` | `CORE_INTERNAL` | orchestration/context-capsule worker internal | core | alias | no | Current caller: chat-lane pack builder per AGENTS.md §1/§11. Gate: internal_caller_migration — becomes internal to `orchestrate`. |
| `synthesize_with_role` | `CORE_INTERNAL` | orchestration internal or host-native response generation | core | alias | no | Current caller: MEDIUM chat-lane Q&A per AGENTS.md §1. Gate: worker_first_parity — worker-first/anti-hallucination gates must survive the move. |
| `llm_models` | `HOST_NATIVE` | Claude Code host-native model capability declaration | host | alias | no | Current caller: none in default routing; used ad hoc for role→model lookup. Gate: host_capability_smoke; later hosts report their own capability sets. |
| `governance_health_check` | `HOOK_EVENT` | startup/session health hook + `workspace`/`job_status` observability | hook | alias | no | Current caller: AGENTS.md §11 pre-heavy-LLM check. Gate: health_visibility_parity. |
| `request_context_compaction` | `HOST_NATIVE` | Claude Code host-native compaction trigger | host | alias | no | Current caller: AGENTS.md §11 (>10K token input). Gate: host_compaction_smoke; Nous records capsule invalidation facts only. |
| `get_pending_notifications` | `CORE_INTERNAL` | MCP progress notifications / host notification adapter | core | alias | no | Current caller: aggregator polling path (superseded by `job_status` as source of truth per AGENTS.md §5). Gate: notification_parity. |
| `task_append_activity` | `HOOK_EVENT` | lifecycle hook event | hook | alias | **yes** | Current caller: control-layer task activity logging. Gate: hook_parity_and_one_clean_release. |
| `task_reconcile_stale_locks` | `WORKER_JOB` | startup janitor/worker | worker | alias | **yes** | Current caller: none in default routing (maintenance-only). Gate: janitor_parity. |
| `registry_lookup` | `CORE_INTERNAL` | core policy enforcement + `workspace` diagnostics | core | alias | no | Current caller: AGENTS.md §3 blocked-path check. Gate: blocked_path_parity — blocked paths are never optional model judgment; enforcement stays in core regardless of tool exposure. |
| `registry_overview` | `CORE_INTERNAL` | core policy enforcement + `workspace` diagnostics | core | alias | no | Current caller: AGENTS.md §3 structure/coverage lookup. Gate: diagnostic_parity. |

### 4.3 Claude Code host-native — hide from default immediately, remove MCP alias after one clean release

Browser and task-ownership tools are Claude Code host-native concerns. Hermes hides the MCP wrapper; the
existing HTTP/library implementations underneath are **not deleted** (see §6.4).

| Tool | Disposition | Replacement | Owner | Compat. | Soft-dep. today |
|---|---|---|---|---|---|
| `browser_screenshot` | `HOST_NATIVE` | Claude Code browser adapter | host | alias | **yes** |
| `browser_navigate` | `HOST_NATIVE` | Claude Code browser adapter | host | alias | **yes** |
| `browser_click` | `HOST_NATIVE` | Claude Code browser adapter | host | alias | **yes** |
| `browser_type` | `HOST_NATIVE` | Claude Code browser adapter | host | alias | **yes** |
| `browser_read` | `HOST_NATIVE` | Claude Code browser adapter | host | alias | **yes** |
| `browser_connect` | `OPTIONAL_ADAPTER` | host browser adapter | host | hidden | **yes** |
| `browser_disconnect` | `OPTIONAL_ADAPTER` | host browser adapter | host | hidden | **yes** |
| `browser_status` | `OPTIONAL_ADAPTER` | host browser adapter | host | hidden | **yes** |
| `browser_get_selected` | `OPTIONAL_ADAPTER` | host browser adapter | host | hidden | **yes** |
| `browser_get_selection_by_id` | `OPTIONAL_ADAPTER` | host browser adapter | host | hidden | **yes** |
| `browser_get_evidence_by_task` | `OPTIONAL_ADAPTER` | host browser adapter | host | hidden | **yes** |
| `browser_get_evidence_by_job` | `OPTIONAL_ADAPTER` | host browser adapter | host | hidden | **yes** |
| `task_create` | `HOST_NATIVE` | Claude Code task bookkeeping | host | alias | **yes** |
| `task_claim` | `HOST_NATIVE` | Claude Code task bookkeeping | host | alias | **yes** |
| `task_release` | `HOST_NATIVE` | Claude Code task bookkeeping | host | alias | **yes** |
| `task_update_status` | `HOST_NATIVE` | Claude Code task bookkeeping | host | alias | **yes** |
| `task_heartbeat` | `HOST_NATIVE` | Claude Code task bookkeeping | host | alias | **yes** |

Caller evidence: all 17 rows are already in today's 23-item `SOFT_DEPRECATED_TOOLS` set (browser_* and the
task_* ownership/lock tools), meaning default agents are already steered away from them. The read/query
subset (`browser_connect`…`browser_get_evidence_by_job`) is `OPTIONAL_ADAPTER` with `hidden_power_user`
compatibility because it has no confirmed default caller today; the action subset
(`browser_screenshot`…`browser_read`, all `task_*` ownership calls) is `HOST_NATIVE` with a one-release
alias because Claude Code's native equivalent is not yet wired (Task 5).

### 4.4 Worker/power-user only — hidden from default

| Tool | Disposition | Replacement | Owner | Compat. | Soft-dep. today | Note |
|---|---|---|---|---|---|---|
| `executor_pool` | `WORKER_JOB` | `orchestrate`/`job_status` background worker | worker | hidden | no | Compatibility execution lane for non-host/background jobs; not a Claude Code default agent tool. |
| `executor_dispatch` | `WORKER_JOB` | `orchestrate`/`job_status` background worker | worker | hidden | no | Same lane as `executor_pool`; async dispatch variant. |
| `pm_approve_next_role` | `POWER_USER` | `authorize_action` | pm | hidden | no | PM-only compatibility operation until orchestration approval is represented by ratified lifecycle events. |
| `memory_forget_plan` | `POWER_USER` | restricted two-step deletion (`memory_forget_two_step`) | pm | hidden | no | Env-disabled by default (`HERMES_MEMORY_FORGET_ENABLED`); never merged into ordinary recall UI. |
| `memory_forget_apply` | `POWER_USER` | restricted two-step deletion (`memory_forget_two_step`) | pm | hidden | no | Same env gate; not hard-delete. |
| `feedback_rules` | `POWER_USER` | PM policy operation | pm | hidden | **yes** | PM-only policy/decision-candidate operation; already soft-deprecated for default agents. |

### 4.5 Drop after replacement evidence and one-release alias

These are not dropped by this document. They are `MODE_MERGED` rows from §4.1 called out here because
Task 6 explicitly targets them for **Release B deletion**, not indefinite alias retention, once caller
evidence is clean:

- Legacy pollers/list wrappers: `parallel_composer_status`, `cancel_composer_job`, `executor_status`,
  `executor_list`, `task_get`, `task_list` — superseded by `job_status`.
- Redundant read aggregators: `code_index_summary`, `registry_overview`, `list_briefs`,
  `repo_diff_stat` (as a standalone tool; `repo` facade retains the mode).
- Manual lifecycle mutations replaced by hooks: `record_answer_learning`, `memory_retain`,
  `task_append_activity`, `task_reconcile_stale_locks`, `get_pending_notifications`.
- Host-native browser/task MCP tools listed in §4.3.

No tool is dropped merely because a doc calls it deprecated. Each Release B removal requires (a) one full
release with zero unknown/real callers of the alias, (b) passing alias-parity tests, and (c) clean
docs/search references — see §5.

## 5. One-release aliases and Release B deletion criteria

**Release A (facade + compatibility, not yet built):**
1. Generate the 74/74 ledger from `tool-schemas.ts` (this document + `buildCapabilityDispositionLedger`)
   and fail tests on any unmapped addition.
2. Add the 12 neutral schemas/handlers as thin calls into existing functions — no duplicated business logic.
3. Replace the hand-maintained dispatch switch in `mcp-server.ts` with a single handler registry.
4. Default `tools/list` exposes only the 12 neutral tools; legacy aliases and power-user tools require an
   explicit compatibility/break-glass audience setting.
5. Update `.claude/settings.json`, skills, `AGENTS.md` routing, and happy-path docs to neutral names only.
6. Emit deterministic alias metadata (`deprecated`, `replacementTool`, `replacementMode`, removal release)
   and record real alias calls without payload/secrets.

**Release B (removal, gated):**
1. Requires one full release of zero unknown callers, passing alias-parity tests, clean docs/search, and
   successful Claude Code happy paths.
2. Deletes alias schemas/handlers only — shared core/HTTP libraries stay where non-MCP callers remain
   (see §6.4).
3. Recomputes registered/default/power counts from runtime exports and regenerates this document. The
   74/23/12 counts in this document are **current-state**, not hard-coded forever; they must be
   regenerated after any runtime change, never hand-edited to match a future target.

**Rollback:** restore alias visibility/exposure map for the compatibility release; never reintroduce a
duplicate implementation.

## 6. Cross-cutting guarantees

### 6.1 Anti-hallucination core stays mandatory

`critique_answer` and `retrieval_failure_message` — the `ANTI_HALU_CORE_TOOLS` in `tool-schemas.ts` — are
never soft-deprecated today and, under the target design, are absorbed into `answer_guard` as
`critique|retrieval_failure` modes. Their anti-hallucination behavior is mandatory and cannot be disabled
by facade convergence: `answer_guard` is a mandatory gate, not an optional power-user tool, and the
one-release alias for `critique_answer`/`retrieval_failure_message` exists only to give external callers a
migration window — it does not create a bypass path around `answer_guard`.

### 6.2 Browser/task HTTP libraries survive MCP wrapper removal

Hiding or removing the MCP tool wrapper for browser (`browser_*`) and task-ownership (`task_create`,
`task_claim`, `task_release`, `task_update_status`, `task_heartbeat`) capabilities does not delete the
underlying HTTP routes or library implementations. Per Task 6 (`Files/patterns`): "Existing browser/task
HTTP libraries/routes may stay for non-MCP callers; removing MCP exposure does not delete those
implementations." Non-MCP callers (dashboard UI, control-layer HTTP clients) keep working through Release A
and Release B; only the MCP tool-schema entry and its handler dispatch are hidden/removed.

### 6.3 No Omni MCP tools

Zero Omni capabilities are added to the MCP surface at any point in this ledger, in Release A, or in
Release B. Task 7's Omni background-worker experiment is explicitly scoped to a subprocess/SQLite adapter
with no public MCP exposure ("Zero new public MCP additions" is a stated TDD/evidence gate in Task 7, and
Task 6's own gate states "No Omni tool is added"). This document contains no row, facade, or alias that
references Omni as an MCP-callable capability.

### 6.4 Why 12 facades, not one mega-tool or 74 individually-managed tools

Each facade has one authority boundary and one data family: mutation modes
(`workspace.ensure`, `evidence.promote`, `memory.checkpoint`, `job_status.cancel`) retain explicit PM/schema
gates, and repository, graph, authority, memory, and evidence stay separate because their trust semantics
differ (live repo state vs. structure sidecar vs. freshness-gated evidence vs. continuity-only memory vs.
governance authority lookups). Collapsing them into fewer facades would blur those trust boundaries;
keeping all 74 as individually-registered top-level tools is the current state this ledger documents but
is not the target — see §2.

## 7. Verification

- `architecture/src/lib/lifecycle/contracts.ts` → `buildCapabilityDispositionLedger()` throws
  `LCE_LEDGER_TOOL_UNKNOWN` for any `TOOLS` entry missing from `MAPPING`, and `LCE_LEDGER_SOURCE_MISSING`
  for any `MAPPING` entry with no corresponding registered tool — this keeps the 74-row mapping this
  document is generated from self-checking.
- `architecture/src/lib/__tests__/lifecycle-contracts.test.ts` exercises that guard.
- Manually re-verified for this document: `TOOLS.length === 74`, `SOFT_DEPRECATED_TOOLS.size === 23`,
  and every one of the 74 tool names in `tool-schemas.ts` has exactly one row in `contracts.ts`'s
  `MAPPING` with no extras on either side.
