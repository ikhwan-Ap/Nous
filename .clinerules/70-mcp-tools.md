# MCP Tools Reference

**Full reference:** `docs/mcp/MCP_TOOL_ROUTING_GUIDE.md`

## ⚠️ CRITICAL: Direct MCP Calls Only

**NO Task tool / sub-agent delegation for MCP operations.**

- ❌ DO NOT spawn sub-agents to call these tools
- ✅ CALL DIRECTLY in your conversation context
- ✅ ALL MCP calls must share same conversation thread

**Why:** Sub-agents create separate contexts → tool call ID conflicts → "No tool call found" errors with 9router/stateless proxies.

---

Available `hermes-governance` MCP tools:

## Signal & Classification

- `detect_signal` — preflight signal routing
- `classify_project_context` — determine subject project and answer mode
- `project_ensure` — **new project first** (`project_ensure/v1`): upsert DB (soft-fail) + idempotent FS scaffold + playbook (`nextTools` / `doNot`); never mkdir/guess manually

## Evidence & Lookup

- `reconcile_high_risk` — RBAC/tenant/stock/payment claims
- `project_brief` — pre-processed project summary
- `task_index` — task list (active/all)
- `registry_lookup` — path registry (blocked check)
- `registry_overview` — full registry view
- `list_briefs` — list available briefs
- `quiet_decision_lookup` — DEC-xxx/C-xxx decisions
- `code_index_summary` — structure/coverage
- `governance_memory_search` — hybrid search: curated files + DB `assistant_knowledge` + `nous-workspace/plans/*.md`; `includeMemoryTurns` default false
- `evidence_inspect` — read-only freshness gate for caseId/path/artifactId (promote ≠ forever-true; follow recommendedCheckOrder)
- `graphify_status` — Graphify structure-scan status (`graphify_status/v1`; exists/lastBuiltAt/paths/freshness; soft-fail if not built)
- `graphify_query` — query `graph.json` by path/prefix/folder/keyword (`graphify_query/v1`; `mayTreatAsPassProof=false`; never write `memory_*`)

## Memory hybrid (Phase 4 — continuity only, never PASS proof)

- `memory_retain` — normal turn → Postgres `memory_records` kind=turn
- `memory_checkpoint` — deliberate checkpoint; **requires** resolving evidence pointer (path|caseId|artifactId); rejects if missing
- `memory_recall` — concise hits + refs; `mayTreatAsPassProof=false`; does not merge evidence blobs
- `memory_status` — counts + outbox lag
- `memory_forget_plan` / `memory_forget_apply` — default **disabled** (`HERMES_MEMORY_FORGET_ENABLED`); safe reject when off

## Validation & Quality

- `retrieval_failure_message` — when evidence missing
- `critique_answer` — self-validate answer
- `record_answer_learning` — record learning from answer

## Safety & Runtime

- `action_gate` — command/action safety verdict (`allowed_read_only` / `needs_pm_review` / `blocked`)
- `mission_boundary_check` — classify mission intent/category/posture; not an executor gate
- `runtime_state` — current runtime state
- `governance_health_check` — context/compression health
- `request_context_compaction` — request compaction

## Composer & Executor

- `compose_context` — build context packet
- `synthesize_with_role` — single LLM synthesis
- `llm_models` — available models
- `composer_chain` — single-role chain
- `parallel_composer_chain` — multi-role/file/batch
- `parallel_composer_status` — poll async composer from DB + filesystem status (power user)
- `cancel_composer_job` — cancel queued/running composer job
- `job_status` — **default** agent poller (`job_status/v1`; composer+executor status/list/cancel)
- `pm_approve_next_role` — approve role progression
- `promote_to_evidence` — promote composer case to evidence (not DB executor/advisor rows — those use HTTP promoteToKnowledge)
- `evidence_inspect` — `evidence_inspect/v1` freshness gate; default current_state → maySupportClaim=false
- `executor_pool` — sync mechanical executor
- `executor_dispatch` — async executor job
- `executor_status` — poll executor job (power user; prefer `job_status`)
- `executor_list` — list executor jobs (soft-deprecate for default agents; prefer `job_status` mode=list)

## Repo Tools

- `repo_status` — git status
- `repo_diff_stat` — diff stat
- `repo_diff_files` — changed files
- `repo_diff_hunks` — diff hunks
- `repo_show_commit` — show commit
- `repo_recent_commits` — recent commits
- `repo_read_file` — read file via MCP
- `repo_search` — search repo

## Meta

- `feedback_rules` — feedback/rules management (**PM-only**; soft-deprecate for default agents)
- `get_pending_notifications` — pending job/event notifications

## Soft-deprecate (keep registered; schema `_meta` + routing; default agents do not use)

- `browser_*` (12) — peripheral UI proof; only when PM asks for browser evidence
- `task_*` (9) — niche lock/control; prefer `job_status` for job polling
- Direct `executor_list` — prefer `job_status` list mode
- `feedback_rules` — PM-gated; not default-agent routing

**Registered count:** 74 (`REGISTERED_TOOL_COUNT` in `tool-schemas.ts`). Soft-deprecate set size: **23**.
**Never soft-deprecate:** `critique_answer`, `retrieval_failure_message`.
**Happy path:** `docs/mcp/MCP_HAPPY_PATH.md` · migrate ops: `docs/mcp/MCP_MEMORY_MIGRATION_OPS.md`.
**Layering:** `repo_*` live > `graphify_query` structure > `evidence_inspect` > `memory_*`.
**Memory:** continuity only — live claims need `repo_*` / `evidence_inspect`. Graphify ≠ PASS proof; do not auto-retain graph into `memory_*`.
