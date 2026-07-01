# Hermes Dashboard

## Current Mode

```txt
DEVELOPMENT_MODE_PHASE_3_COMPLETE_PHASE_4_P002_ACTIVE_AGENT_CONTROL_LAYER_V0_2_READY
```

## Agent Pool (DEC-005)

```txt
Hermes is an Agent Pool Conductor.
- Default formation: Planner, Reviewer, QA, Risk (4 roles)
- N-agent support: architecturally allowed
- Role assignment determines function, not agent identity
- Autonomous execution: BLOCKED (P-003)
- High-risk actions: PM approval required
```

## Phase Gate Status

| Phase | Status |
|---|---|
| Phase 0 — Markdown memory | ✅ DRY_RUN_PASS |
| Phase 1 — Telegram controller | ✅ PASS |
| Phase 2 — Event Store + Canonical | ✅ 2C expanded |
| Phase 3 — Baseline Sample | ✅ BASELINE PASS SAMPLE BASED |
| Phase 4 — Risk Policy Matrix | ✅ APPROVED_WITH_CONDITIONS |
| Phase 4 — Runtime | ❌ NOT_ENABLED |
| P-002 — Raw RAG | ✅ ACTIVE (DEC-006, 108 files) |
| P-001..P-013 Policy Matrix | ✅ ACTIVE (DEC-007 approved, 13 policies live) |
| P-003 — Autonomous | ❌ BLOCKED |
| P-009 — Stock cutover | ❌ BLOCKED |

## Missions

Classification per `docs/governance/HERMES_MISSION_BOUNDARY.md`.

| ID | Scope | Class | Agents | Status |
|---|---|---|---|---|
| C-013 | Stock divergence analysis | SmartPOS analysis case | Planner, Reviewer, QA | ✅ CLOSED — PASS_WITH_FOLLOW_UPS |
| C-014 | RBAC deep-dive audit | SmartPOS analysis case | Planner, Reviewer | ✅ CLOSED — PM decision |
| C-015 | RBAC redesign analysis | SmartPOS analysis case (drifted deep) | Planner | ✅ CLOSED — Done, do not reopen as default Hermes work |
| C-016 | Asisten owner + user creation fix | SmartPOS execution backlog | — | ⏸ NOT STARTED — needs explicit PM activation |

## RAG Pipeline

| Batch | Files | Status |
|---|---|---|
| Batch 1 embedded | 14 (Tier 3-5) | ✅ Active |
| Batch 2 companion | 94 | ✅ Active |
| Hard blocked | 19 | 🔒 |
| Smoke blocked | 1 | 🔒 |
| **Total searchable** | **108** | Telegram `/rag` |

Additional info:
- Anchored to 7 clean summaries
- LLM: Planner via 9router local (for RAG role)
- Authority filter active (DEC-006)

## Hermes v2 Runtime Assistant

```txt
Status: ACTIVE (analysis-only, runtime execution still NOT_ENABLED)
Flow: parse -> small-talk guard -> memory recall -> search -> LLM role loop -> critic -> learn
LLM roles rotate by intent: planner / reviewer / audit / executor (no longer fixed to one model)
Model: config/hermes-llm.json
  - planner/audit/reviewer/rag: Planner
  - default/general: Xiaomi
  - architect: Thinking-agent
  - light: mimo-v2.5
  - executor: Executor (BLOCKED by P-003)
Memory: Postgre assistant_knowledge + assistant_feedback (normalized fingerprint, fuzzy recall, 30d TTL, confidence>=50 filter)
Channels share one memory: Telegram /ask, HTTP /api/ask, OpenAI-compatible /v1/chat/completions, n8n workflow
```

Commands / endpoints:

```txt
Telegram: /ask, /ask ringkas, /ask detail, /memory, /policy, /coverage
HTTP    : /api/ask, /api/memory, /v1/models, /v1/chat/completions, /api/health, /api/project (token + rate-limit guarded)
CLI     : npm run hermes:v2:server | hermes:v2:memory | hermes:v2:memory -- --prune | hermes:v2:sql
UI      : n8n (OpenAI-compatible node → Hermes via Cloudflare tunnel), NextChat / Open WebUI / LobeChat
```

## Recent Activity

| Date | Action |
|---|---|
| 2026-07-01 | Admin Table Audit pipeline DONE: normalizer→classifier→patch planner→executor pack (P0-P8 all implemented). Full 12-group rerun optional. |
| 2026-07-01 | Handoff/plan cleanup: 23 handoffs → 6 active (3 consolidated + master + 2 recent). 2 plans → achieved. Root stray files relocated. |
| 2026-06-30 | Admin Table Audit POC run: 12 groups scanned, 212 raw findings, ~20min elapsed. Runner: `tmp-audit-all-tables.mjs`. |
| 2026-06-28 | 9router auto-limit daemon: per-key per-model, strict 403/access-denied only. Qwen bot patched for API key extraction. |
| 2026-06-25 | Config dehardening R2A-R2B.5 complete: handler-context.ts, tool-handlers.ts extracted. |
| 2026-06-13 | Composer Hybrid v2: parallel_composer_chain + sequential fallback merged. |
| 2026-06-09 | Learning Loop n8n → Hermes DONE: closed bi-directional gap. n8n events sent to `/api/audit/events` ingested into `assistant_feedback` and `assistant_knowledge`. New endpoint `GET /api/control-room/learning-loop`. 5 n8n workflows active. |
| 2026-06-08 | Composer Rev DONE: A0 Workspace State + A4 Risk Heuristic + A4 Context Trimming + A2/A6 Escalation Tiers. 4 new modules + 3 modified modules. 258 tests PASS. |
| 2026-06-08 | Control Room v2 LOCAL DONE: protected endpoints `/api/control-room/health`, `/api/projects`, `/api/sessions`, `/api/metrics/tokens`, `/api/audit/events`, `/api/risk/logs`. 5 n8n workflow files. 280/280 tests PASS. |
| 2026-06-08 | Security/backup/deploy hardening LOCAL DONE: Nous config.yaml backed up, checkpoints/pre_update_backup enabled, tirith fail-closed, lazy installs disabled. `security:audit`, `security:permissions`, `db:backup`, `backup:offsite`, `logs:rotate` scripts added. |
| 2026-06-08 | Nous/Hermes Bridge Integration: MCP bridge fix, metadata seeding (1000 paths to PostgreSQL), Telegram gateway config updated with governance rules. |
| 2026-06-08 | Hermes v2 UI integration: use n8n → OpenAI-compatible node → Hermes server. Flowise/Langflow references removed. |
| 2026-06-07 | Hermes v2 runtime assistant: orchestrator (search+LLM loop+critic+learn), Postgre memory, /ask + web server + OpenAI-compatible API |
| 2026-06-07 | Memory hardening: normalized fingerprint, fuzzy recall, TTL/prune, confidence+garbage filter; inspector `/memory` + `hermes:v2:memory` + `hermes:v2:sql` |
| 2026-06-07 | Visual UI: Flowise/Langflow removed; n8n used as visual workflow tool (OpenAI-compatible node → Hermes) |
| 2026-06-07 | LLM role rotation by intent (planner/reviewer/audit/executor); model config updated in hermes-llm.json |
| 2026-06-07 | Project isolation + topic lock + scope buttons + UX guards merged to main |
| 2026-06-07 | Security hardening: API token required, CORS allowlist, Telegram allow-list, SQL read-only guard, LLM timeout+retry |
| 2026-06-07 | Output cleanup: small-talk guard, compact mode, model shown, internal critic/loop hidden by default; project-agnostic + PM-as-final-gate prompt |
| 2026-06-07 | P0/P1 Audit fixes baseline: 5 critical + 10 high (orchestrator logic, memory tier, regex /g, config validation, memory leak, logging, cache limit, token estimation, encoding fix) |
| 2026-06-07 | Dashboard redesign v2: modern CSS (glow/shimmer/semantic), Chart.js enhanced, ARIA accessibility, print media, XSS guard (`escapeHtml`), color-coded KPI, status dots |
| 2026-06-07 | ESM fix: __dirname replaced with import.meta.url + fileURLToPath for Node.js ESM compatibility |
| 2026-06-07 | PM approves Phase 4 runtime (awaiting `HERMES_RUNTIME_ENABLED=true`); execution plan Phase 1-5 drafted |
| 2026-06-06 | DEC-006: P-002 approved, raw RAG batch 1 active |
| 2026-06-06 | Batch 2 final: 94 companion context (58+22+14) |
| 2026-06-06 | Mission boundary added: C-013/C-014/C-015 closed as SmartPOS analysis cases; C-016 deferred execution backlog |
| 2026-06-06 | Audit cleanup: legacy telegram-bot.stub.ts dihapus (telegraf already removed), package scripts dirapikan, `npm run typecheck` PASS, `phase2:sql:dry-run` regen PASS with CASCADE/NOT NULL hardening |
| 2026-06-06 | SQL safety recheck: `.env` DB URL present, real `phase2_event_store_setup_rollback.sql` executed in BEGIN..ROLLBACK PASS, `phase2:db:validate` PASS (5 events, caught_up, rawContentIngested=false) |
| 2026-06-06 | Command registry refactor steps 1-4 DONE: `lib/commands.ts`, `commandRegistry`, typecheck PASS, assistant dry-run smoke PASS |
| 2026-06-06 | Controller split continued: LLM client to `lib/llm.ts`, RAG formatter to `lib/rag-format.ts`, raw RAG handlers to `lib/raw-rag.ts`, metadata/source validators to `lib/metadata-source.ts`, brief/curated to `lib/brief-curated.ts`; telegram-assistant.ts reduced to ~975 lines, typecheck/smoke PASS |
| 2026-06-06 | RAG UX modes added: `/rag <topic>`, `/rag detail <topic>`, `/rag sources <topic>` (LLM-free); `LLM_USAGE_POLICY.md` added |
| 2026-06-06 | Agent Registry v0.2: role names (no W-001) |
| 2026-06-06 | Telegram `/rag` LLM: Xiaomi via 9router local |
| 2026-06-06 | Stock anchor fix: C-013 analysis + divergence plan loaded |

## Blocked Items

```txt
Phase 4 runtime: NOT_ENABLED (PM APPROVED 2026-06-07; awaiting HERMES_RUNTIME_ENABLED=true)
Raw RAG unrestricted: BLOCKED (authority filter active)
Postgre raw MD import: BLOCKED
Autonomous action/auto-fix: BLOCKED (P-003)
Stock final cutover: BLOCKED (P-009)
Production deploy/migrate/seed: BLOCKED
Smoke test: DEFERRED
```

## Next Actions

Default focus: build Hermes framework. Do not start SmartPOS execution items unless PM explicitly activates them. See `docs/governance/HERMES_MISSION_BOUNDARY.md`.

```txt
Hermes framework (default focus):
- Phase 1-5 COMPLETE (235 tests PASS, 254 total tests PASS, typecheck clean)
- Registry_split: 1000 paths populated (allow_default=7, allow_task_specific=835, block_default=158)
- Metadata integration DONE
- PM may enable Phase 4 runtime via HERMES_RUNTIME_ENABLED=true
- See: docs/blueprints/PHASE_4_RUNTIME_EXIT_CRITERIA.md

SmartPOS analysis follow-ups (only when PM commands):
- PM review C-013 divergence analysis (G-001)
- C-013 follow-ups: G-002 through G-007
- Batch 2 blocked: PM may review anytime

SmartPOS execution backlog (BLOCKED until PM activation):
- C-016: asisten owner + user creation fix (deferred, heavy)

Gap audit execution plan (Phase 1-5 COMPLETE):
- Phase 1: synthesis & leak hardening — DONE
- Phase 2: intent & scope — DONE
- Phase 3: retrieval ranking & language — DONE
- Phase 4: advisor/composer integration — DONE
- Phase 5: 1000 MD metadata index — DONE
- See: docs/hermes-learning/HERMES_RUNTIME_GAP_AUDIT_AND_EXECUTION_PLAN.md
```
