# Hermes Living Architecture

Status: living reference

## Runtime lanes

- Input lanes: Telegram, dashboard HTTP, n8n webhook, MCP stdio clients.
- Context lane: signal detection, project classification, registry/search/memory/context pack.
- Composer lane: `composer_chain`, `parallel_composer_chain`, role outputs, aggregate/judge.
- File review lane: `parallel_composer_chain(mode=file_review)` runs reviewer/audit/qa per target, then per-task judge plus aggregate readiness.
- Executor lane: `executor_pool` and async executor dispatch are PM-gated write paths.
- Evidence lane: repo scanner, registry, memory, Graphify, docs.

## Database table map

Source: `architecture/db/migrations/*`.

- workspace/session + LLM metrics: `2026-06-08_workspace_sessions_llm_metrics.sql`
- signal audit trail: `2026-06-16_signal_audit_trail.sql`
- compression cache: `2026-06-16_compression_cache.sql`
- advisor job persistence: `2026-06-25_advisor_job_persistence.sql`
- executor/artifact persistence: `2026-06-25_executor_artifact_persistence.sql`
- artifact registry FK/batch polish: `2026-06-25_artifact_registry_fk_fix.sql`, `2026-06-25_artifact_registry_batch_a_polish.sql`

## Failure flows

- LLM timeout: role result becomes timeout/parse_error; partial results remain usable; PM decides retry/escalate.
- DB unavailable: persistence/memory features degrade or server startup can fail depending path; do not invent state.
- MCP error: return tool error; no autonomous fallback execution.
- Graphify error/unavailable: omit Graphify evidence and continue with repo/search evidence.
- PM-gated executor: blocked/needs_pm_review means read-only plan only; no patch/apply.

## 9Router fallback

9Router is the LLM routing/proxy layer. Model/provider fallback belongs in config/runtime routing and must be surfaced in artifacts when a fallback model is used.

## Graphify API notes

Build request uses `projectSlug`, not `slug`:

```http
POST /api/projects/build-graphify
{ "path": "D:/path/to/project", "projectSlug": "my-project" }
```

Graphify is optional read-only code evidence, not project memory and not a PM decision source.

## Route ownership

HTTP adapters live under `architecture/scripts/hermes/routes/*`. Core behavior should remain in `lib/*`; routes and MCP handlers should stay thin adapters.

## Async executor dispatch

- `executor_dispatch`: fire-and-forget async job, returns jobId immediately.
- `executor_status`: poll job status (queued/running/finished/failed).
- `executor_list`: list recent jobs.
- Jobs persisted in `executor_jobs` + `artifact_registry` tables.
- External workers: OpenCode, Claude Code dispatched via `external-worker.ts`.

## MCP tool inventory

62 tools registered (2026-07-09). Source: `mcp/tool-schemas.ts`.

Categories:
- Signal/routing: detect_signal, classify_project_context
- Safety: action_gate, mission_boundary_check, runtime_state, registry_lookup
- Evidence: governance_memory_search (hybrid: files + DB + plans), reconcile_high_risk, quiet_decision_lookup, repo_*
- Composer: compose_context, synthesize_with_role, composer_chain, parallel_composer_chain
- Executor: executor_pool, executor_dispatch, executor_status, executor_list
- Task/project: task_index, project_brief, list_briefs, code_index_summary, registry_overview
- Lifecycle: pm_approve_next_role, promote_to_evidence, record_answer_learning, feedback_rules
- Utility: retrieval_failure_message, critique_answer, llm_models, governance_health_check, request_context_compaction, get_pending_notifications

## Key extracted modules (2026-07-02)

| Module | Extracted from | Responsibility |
|--------|---------------|----------------|
| `lib/advisor-job-state.ts` | `hermes-v2-server.ts` | Advisor job queue/concurrency/lifecycle |
| `lib/smoke-checklist.ts` | `hermes-v2-server.ts` | Smoke checklist parse/toggle/signoff |
| `lib/dashboard-payloads.ts` | `hermes-v2-server.ts` | Plans/evidence/settings payloads |
| `lib/composer-chain.ts` | — | Shared context pack per parallel run |
| `lib/task-swarm.ts` | — | Heuristic judge default, cross-task conflicts |
