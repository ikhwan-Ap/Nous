# Active State

## Current Mode

```txt
DEVELOPMENT_MODE_PHASE_3_COMPLETE_PHASE_4_P002_ACTIVE_AGENT_CONTROL_LAYER_V0_2_READY
```

## Phase Status

| Phase | Status |
|---|---|
| Phase 0-2 | PASS |
| Phase 3 (3A+3B+3C) | BASELINE PASS SAMPLE BASED |
| Phase 4 Policy Matrix | APPROVED_WITH_CONDITIONS (2026-06-06) |
| Phase 4 Runtime | NOT_ENABLED (exit criteria DEFINED + MET, PM APPROVED 2026-06-07; awaiting `HERMES_RUNTIME_ENABLED=true`) |
| P-002 Raw RAG | ACTIVE (DEC-006, 108 files, authority filter) |
| P-001..P-013 Policy Matrix | ACTIVE (DEC-007 approved, 13 policies live) |

## Agent Control Layer

```txt
v0.2 simplified: Planner, Reviewer, QA, Risk (role names, no W-001 prefix)
PM command → Hermes auto-classify → briefs → handoffs → verdict
Proven: C-013 (3-agent), C-014 (4-agent N-agent expansion)
```

## RAG Pipeline

```txt
108 files searchable via Telegram /rag
  - 14 embedded (Tier 3-5)
  - 94 companion context
  - Anchored to 7 clean summaries
  - LLM: Planner via 9router local (for RAG role)
```

## Mission Boundary

```txt
Default focus: build Hermes framework.
SmartPOS analysis missions (C-013/C-014/C-015) are CLOSED and must not be reopened
  as default Hermes work. They live as evidence, not as active scope.
SmartPOS execution backlog (e.g. C-016) is BLOCKED until explicit PM activation.
See docs/governance/HERMES_MISSION_BOUNDARY.md.
```

## Completed (SmartPOS analysis cases — closed)

```txt
C-013: Stock divergence analysis (PASS_WITH_FOLLOW_UPS, 8 follow-ups) — CLOSED
C-014: RBAC deep-dive audit (PM decision, forwarded to C-015) — CLOSED
C-015: RBAC redesign analysis (asisten owner spec, permission matrix confirmed) — CLOSED, do not reopen
DEC-006: P-002 approved with authority filter conditions
L4 Evidence Ladder: 10 runtime samples, 8 clean summaries
Batch C+D: 1000 file authority extraction + 11 domain clusters
Audit cleanup: telegraf removed, legacy telegram-bot.stub.ts deleted, package scripts cleaned, typecheck PASS
SQL hardening: phase2 migration generator hardened (events + canonical_states project_id NOT NULL ON DELETE CASCADE), regen PASS
SQL rollback exec: phase2_event_store_setup_rollback.sql executed via real DB connection (BEGIN..ROLLBACK), no state changed
DB validate (read-only): phase2:db:validate PASS — eventCount=5, projection_status=caught_up, state_version=5, rawContentIngested=false, metadata_seed COMMITTED, registry_1000_paths_seeded
Command registry refactor: steps 1-4 DONE (`lib/commands.ts`, commandRegistry, typecheck/smoke PASS); Phase 4 runtime remains NOT_ENABLED
Controller split: LLM client to `lib/llm.ts`, RAG formatter/policy glossary to `lib/rag-format.ts`, raw RAG Batch 1/2 handlers to `lib/raw-rag.ts`, metadata/source validators to `lib/metadata-source.ts`, brief/curated handlers to `lib/brief-curated.ts`; telegram-assistant.ts reduced to ~975 lines; typecheck/smoke PASS
RAG UX: `/rag <topic>` summary, `/rag detail <topic>` synthesis, `/rag sources <topic>` evidence-only/no-LLM; `docs/guides/LLM_USAGE_POLICY.md` added
Controller split step 5 DONE: gate to `lib/gate.ts`, action gate to `lib/action-gate.ts`, fallback intent classifier+response to `lib/intent.ts`, status/projection/readiness reports to `lib/reports.ts`; telegram-assistant.ts reduced to ~527 lines (wiring/bot glue only); typecheck/smoke PASS
Phase 4 runtime dry-run harness DONE (read-only Risk Brain): `lib/policy-matrix.ts` (13 policies P-001..P-013 + evaluatePolicy) + `phase4-runtime-dry-run.ts`; verdicts BLOCKED/NEEDS_PM_APPROVAL/PASS_READ_ONLY; 7 default cases PASS; Phase 4 runtime remains NOT_ENABLED, autonomous BLOCKED; report at `projects/my-monorepo/phase4_runtime_dry_run_report.json`
Phase 4 cockpit DONE: Telegram `/policy <action>`, `/policy sources <action>`, `/policy plan <action>`, `/policy export <action>`, `/coverage`; deterministic, no LLM; export writes `projects/my-monorepo/phase4_policy_eval_latest.json`
Test framework DONE: `npm test` via `node:test` + tsx; 21 tests PASS for policy-matrix, action-gate, intent classify; no extra dependency added
Help command updated to list `/policy*` and `/coverage`
Hermes v2 runtime assistant DONE: parse -> memory -> search -> LLM loop -> critic -> learn; Telegram `/ask`, web cockpit (`npm run hermes:v2:server`), OpenAI-compatible API (`/v1/chat/completions` for Open WebUI). Knowledge stored in Postgre `assistant_knowledge` + `assistant_feedback`; truth is evolving (active/superseded/rejected). Runtime remains NOT_ENABLED, P-003 BLOCKED. See docs/blueprints/HERMES_V2_RUNTIME_ASSISTANT_BLUEPRINT.md.
```

## Blocked

```txt
Phase 4 runtime: NOT_ENABLED (exit criteria MET, PM APPROVED 2026-06-07 — awaiting env flag)
Autonomous execution: BLOCKED (P-003) — to be lifted stepwise per policy
Stock cutover: BLOCKED (P-009)
Raw RAG unrestricted: BLOCKED
Smoke test: DEFERRED
Production: BLOCKED
```

See `docs/blueprints/PHASE_4_RUNTIME_EXIT_CRITERIA.md` for the full criteria, status, and enable steps.

## Progress Map

See `docs/guides/HERMES_PROGRESS_MAP.md` for current breakdown:
- Stable foundation
- Half-built but safe
- Misleading / noisy areas
- Recommended next build step (command registry refactor before Phase 4 runtime)

## Audit Fixes Baseline (2026-06-07)

```txt
15 bugs fixed in single session (dashboard + orchestrator + memory + llm + server):
- CRITICAL: orchestrator.ts logic flow overlap (isGeneralPath + earlyChallengeSignal) — refactored to guard clause
- CRITICAL: memory.ts storeGeneralKnowledge hardcoded WHERE 1 > (llm_general tier never updated) → now parameterized trustTier()
- CRITICAL: redaction.ts global regex /gi on .test() = stateful → removed /g flag
- CRITICAL: orchestrator.ts buildPmPersona silent catch → added HERMES_DEBUG logging
- CRITICAL: llm.ts JSON.parse without runtime validation → added shape guard (providers, models, limits required)
- HIGH: hermes-v2-server.ts composeBuckets memory leak → added cleanup in setInterval
- HIGH: llm.ts fetch errors swallowed → added catch logging with provider/attempt context
- HIGH: llm.ts empty catch blocks → added HERMES_DEBUG logging for JSON/response errors
- HIGH: memory.ts projectId row.rows[0].id null access → optional chaining + guard throw
- HIGH: dashboard.js 401 only checked analytics → now checks all 3 endpoints
- HIGH: llm.ts escalationFor null for unknown roles → fallback to null with debug warning
- HIGH: hermes-v2-server.ts res.writeHead after socket destroyed → added headersSent guard
- HIGH: pm-persona.ts personaCache unbounded → max 20 entries FIFO eviction
- HIGH: llm.ts context truncation *3 (bad for Indonesian) → *2 for better non-ASCII support
- MEDIUM: hermes-v2-server.ts encoding â€ → HTML em-dash &#8212;
Dashboard: modern CSS (glow/shimmer/semantic), Chart.js enhanced, ARIA, print media, XSS guard
TypeScript: 0 errors; Tests: 224 PASS
Execution plan: docs/hermes-learning/HERMES_RUNTIME_GAP_AUDIT_AND_EXECUTION_PLAN.md (Phase 1-5)
```

## Pending

```txt
Hermes framework latest: controller split step 5 DONE; Phase 4 cockpit DONE (`/policy`, `/policy sources`, `/policy plan`, `/policy export`, `/coverage`); test framework DONE (`npm test`, 224 tests PASS across modules); runtime exit criteria DEFINED + MET (PM APPROVED 2026-06-07).
Security hardening DONE: API token required, CORS allowlist (HERMES_V2_ALLOWED_ORIGIN), Telegram allow-list enforced, SQL read-only guard + SET TRANSACTION READ ONLY, LLM timeout + retry (AbortController, 30s / 2 retries, env-configurable).
Repo hygiene DONE: tsconfig.json added (typecheck = `tsc --noEmit -p tsconfig.json`), root markdown reorganized into docs/{handoffs,blueprints,guides,governance,reports} (code-referenced ledgers stay at root).
Hermes v2 runtime assistant DONE: orchestrator (parse->memory->search->LLM role loop->critic->learn), Postgre memory (assistant_knowledge + assistant_feedback), Telegram `/ask`+`/memory`, web server + OpenAI-compatible `/v1` + `/api/ask`/`/api/memory`. Visual UI via n8n (OpenAI-compatible node → Hermes endpoint). LLM roles rotate by intent (planner/reviewer/audit/executor); model=config/hermes-llm.json (planner/audit/reviewer/rag: Planner, default/general: Xiaomi, architect: Thinking-agent, light: mimo-v2.5). Memory hardened (normalized fingerprint, fuzzy recall, TTL 30d, confidence>=50 + garbage filter, prune). Project-agnostic prompt; PM=final decision gate.
Next Hermes work: Phase 1-5 COMPLETE (235 tests PASS, 254 total tests PASS, typecheck clean). Registry_split: 1000 paths populated (allow_default=7, allow_task_specific=835, block_default=158). Metadata integration DONE. PM may enable Phase 4 runtime via `HERMES_RUNTIME_ENABLED=true` (see docs/blueprints/PHASE_4_RUNTIME_EXIT_CRITERIA.md); until then analysis_only_read_only remains active.
Composer Rev (2026-06-08) DONE: A0 Workspace State + A4 Risk Heuristic + A4 Context Trimming + A2/A6 Escalation Tiers completed. 4 new modules + 3 modified modules. 258 tests PASS. Postgre migration for workspace_sessions, llm_metrics, project_topic_sources, risk_heuristic_logs created. Telegram /project command with session management added. See docs/handoffs/HERMES_HANDOFF_2026-06-08_COMPOSER_REV.md.
Hermes v2 UI integration: use n8n (already installed) → OpenAI-compatible node → Hermes server (http://127.0.0.1:8731/v1, Bearer <HERMES_V2_API_TOKEN>, model: hermes-v2). Flowise/Langflow references removed.
Security/backup/deploy hardening LOCAL DONE (2026-06-08): Nous config.yaml backed up + `api_key` moved to env reference, checkpoints/pre_update_backup enabled, tirith fail-closed, lazy installs disabled; secret rotation/backup/Cloudflare/server/terminal-backend/log-rotation docs added; `security:audit`, `security:permissions`, `db:backup`, `backup:offsite`, `logs:rotate` scripts added; deploy/CI skill drafts + Dockerfile/Caddyfile added; `audit/ledger.jsonl` seeded; permission audit returns ok for `.env` and Nous config. Production deploy, off-machine backup target, Cloudflare named tunnel, and CI secrets remain PM-gated.
Control Room v2 LOCAL DONE (2026-06-08): protected endpoints `/api/control-room/health`, `/api/projects`, `/api/projects/import`, `/api/sessions`, `/api/metrics/tokens`, `/api/audit/events`, `/api/risk/logs`; 5 n8n workflow files under `docs/guides/n8n/`; launcher multi-import. Verification: typecheck clean, 280/280 tests PASS, security:audit high=0 (low backup warning until local pg_dump runs), smoke `/api/control-room/health` PASS and `/api/projects` unauth 401.
Learning Loop n8n -> Hermes DONE (2026-06-09): closed bi-directional gap. n8n events sent to `/api/audit/events` are now ingested into `assistant_feedback` (always) and `assistant_knowledge` (tier rendah only: `metadata_index` Tier 2 for ops_metrics, `llm_general` Tier 1 for PASS answers). BLOCKED/PM_REVIEW/DISCUSS only feedback (no knowledge). New endpoint `GET /api/control-room/learning-loop` reports synced/degraded/db_disconnected. New env flag `HERMES_LEARNING_LOOP_ENABLED` (default true) for rollback. Dashboard Control Room tab adds "Learning Loop" card. 5 n8n workflows now `active=true` (Telegram nodes confirmed absent per PM-REM-HERMES-SERVER-005 -> Nous gateway only). Plan: `docs/plans/HERMES_LEARNING_LOOP_N8N_INTEGRATION_PLAN.md`. Ops checklist: `docs/guides/HERMES_V2_OPS_CHECKLIST.md`. Verification: typecheck clean, 284/284 tests PASS, all n8n JSON valid.
C-013 follow-ups: G-001 through G-007 (SmartPOS analysis follow-ups; only when PM commands)
C-016: Asisten owner + user creation fix (SmartPOS execution backlog; deferred, heavy, NOT STARTED)
Batch 2: 1 smoke test blocked + 19 hard blocked
Template v0.2 tiered: drafted, pending adoption for next Hermes mission
```
