# HERMES_MCP_EVIDENCE_MEMORY_OS_PLAN

**Status:** DONE — **code complete** (ACHIEVED_CODE). Production gate **PARTIAL_OPS** (PM sign-off + freeze residual accept still open; not YES).  
**Achieved:** 2026-08-06 · Final audit: [`M_FINAL_PRODUCTION_AUDIT.md`](../../projects/hermes/runtime/evidence/mcp-os-audit/2026-08-06-triad/M_FINAL_PRODUCTION_AUDIT.md) → **PASS_WITH_GAPS**  
**Created:** 2026-08-06  
**Cursor plan:** `hermes_mcp_memory_os_62e46e83`  
**Evidence run:** `projects/hermes/runtime/evidence/mcp-os-audit/2026-08-06-triad/`  
**Ledger:** `projects/hermes/nous-workspace/achieved/HERMES_MCP_EVIDENCE_MEMORY_OS_20260806.md`  
**Triad lock:** [`../TRIAD_AUDIT_SYNTHESIS.md`](../TRIAD_AUDIT_SYNTHESIS.md) (D-01…D-16)  
**Production gate:** [`../HERMES_MCP_PRODUCTION_READY_GATE.md`](../HERMES_MCP_PRODUCTION_READY_GATE.md)  
**Happy path / surface:** [`../../mcp/MCP_HAPPY_PATH.md`](../../mcp/MCP_HAPPY_PATH.md) · [`../../mcp/MCP_SURFACE_VS_PLAN.md`](../../mcp/MCP_SURFACE_VS_PLAN.md) · [`../../mcp/MCP_MEMORY_MIGRATION_OPS.md`](../../mcp/MCP_MEMORY_MIGRATION_OPS.md) · [`../../mcp/MCP_LAYER_FOLDERS.md`](../../mcp/MCP_LAYER_FOLDERS.md)

## PM ops residual (not blocking code Done)

1. Formal PRODUCTION_READY checklist sign-off (Phase 1–4 Done language)
2. Accept or waive async freeze residual (mission/route metadata live under freeze)
3. Confirm memory SQL on any non-local runtime DB

## Brief

Rapikan MCP Hermes (kategori + soft-deprecate + bootstrap), perjelas Evidence vs Artifact vs Knowledge, Chronalyn-style memory hybrid di PostgreSQL, async progress berpersen. Triad audit (UX / freshness / judge) **locked** — see synthesis.

**PM rule (HARD):** Production-ready only. No MVP ship. Phase **Done** = production gate PASS (tests + docs sync + stable contracts + no theater anti-halu), not “surface landed”.

## Production bar (non-negotiable)

Full checklist: [`HERMES_MCP_PRODUCTION_READY_GATE.md`](../HERMES_MCP_PRODUCTION_READY_GATE.md).

Summary — every phase must deliver:

1. **Stable contracts** — versioned agent JSON (`job_status/v1`, `evidence_inspect/v1`, …); mapped enums; aggregator-safe fields.
2. **Terminal honesty** — `terminal`/`stopPolling` correct; `not_found` stops poll and must not look like success; clear `errorCode`s.
3. **Soft-deprecate real** — schema `_meta['hermes/softDeprecated']` **and** AGENTS/clinerules/routing (not docs-only theater).
4. **Anti-halu first-class** — `critique_answer` + `retrieval_failure_message` stay Core; **never** soft-deprecate.
5. **Evidence honesty** — `evidence_inspect` conservative `maySupportClaim` (default `current_state` → false); `mustRevalidate` always; no fake freshness; dual promote enforced in descriptions.
6. **Tests + docs** — unit tests for facade/inspect/cancel/meta/project_ensure/memory; single-truth tool count (`REGISTERED_TOOL_COUNT`, currently **72**).
7. **No memory-as-PASS** — Phase 4 turn/checkpoint must not be treatable as completion proof.

Reject: “good enough for now”, stubs agents will cite as truth, MVP then harden.

## Defaults (locked)

- MCP first, memory second
- Chronalyn-Hermes V1 = Postgres + tools di `hermes-governance` (no SQLite, no wajib Hindsight/Mnemosyne)
- Soft-deprecate = keep tool, schema meta + docs/routing bilang jangan pakai default
- Evidence trust = path + promote + trust_label (bukan self-label teks)

## Glossary (D-04)

| Term | Meaning | Storage |
|------|---------|---------|
| **Composer artifact** | Raw composer/role job output (case-scoped) | FS `runtime/evidence/composer/.registry/<caseId>/` + case manifest |
| **Persisted artifact** | Executor/advisor DB-backed job artifact row | FS `runtime/evidence/...` + DB artifact tables |
| **Evidence** | Promoted artifact/case; may support claims if fresh/valid | promote path + registry; promote ≠ forever-true |
| **Knowledge** | Q&A reusable | `assistant_knowledge` |
| **Memory turn** | Continuity session (bukan bukti) | `memory_records` kind=turn — **shipped** (Phase 4 code; formal gate Done still open) |
| **Checkpoint** | Deliberate memory; `evidence` = pointer path/caseId only | `memory_records` kind=checkpoint — **shipped** (Phase 4; pointer must resolve via `evidence_inspect`) |

**Precedence (D-14):** live_code > decisions > promoted evidence > curated knowledge > plan_md/metadata > memory_turn > llm_general

## Folder tree (canonical)

```text
projects/<slug>/
  nous-workspace/          # agent plans/state
  runtime/evidence/        # proof artifacts
  runtime/evidence/context-snapshots/  # composer freeze
  runtime/graphify/        # code graph scan ONLY
  test/
```

**Memory** = Postgres `memory_records` — not a chat-dump folder. See [`../../mcp/MCP_LAYER_FOLDERS.md`](../../mcp/MCP_LAYER_FOLDERS.md).

## Tool matrix (baseline inventory)

**Registered count (single truth):** `architecture/src/mcp/tool-schemas.ts` → `REGISTERED_TOOL_COUNT` = **72** (includes `job_status` + `evidence_inspect` + `project_ensure` + 6× `memory_*` + soft-deprecated browser/task).

### Core (keep)

| Category | Tools |
|----------|-------|
| signal | `detect_signal`, `classify_project_context` |
| safety | `action_gate`, `mission_boundary_check`, `runtime_state`, `registry_lookup` |
| evidence | `governance_memory_search`, `quiet_decision_lookup`, `project_brief`, `reconcile_high_risk`, `retrieval_failure_message`, `critique_answer`, `record_answer_learning`, `feedback_rules` (PM-only), `code_index_summary`, `registry_overview`, `list_briefs`, `task_index`, `evidence_inspect`, `project_ensure`, repo_* (8) |
| memory | `memory_retain`, `memory_checkpoint`, `memory_recall`, `memory_status`, `memory_forget_plan`, `memory_forget_apply` (forget default off) |
| context | `compose_context`, `synthesize_with_role`, `llm_models`, `governance_health_check`, `request_context_compaction` |
| composer | `composer_chain`, `parallel_composer_chain`, `parallel_composer_status`, `cancel_composer_job`, `job_status`, `pm_approve_next_role`, `promote_to_evidence` |
| executor | `executor_pool`, `executor_dispatch`, `executor_status`, `executor_list` |
| notify | `get_pending_notifications` |

### Soft-deprecate (D-01 / D-10 — keep registered; schema `_meta` required)

| Group | Tools | Why |
|-------|-------|-----|
| browser | `browser_*` (12) | Peripheral UI proof |
| task_control | `task_*` (9) | Niche lock; overlap job status mental model |
| list | direct `executor_list` | Prefer `job_status` mode=list |
| rules | `feedback_rules` default-agent use | PM-only |

**Live soft-deprecate set size:** **23** (`SOFT_DEPRECATED_TOOLS` in `tool-schemas.ts`).

### Known gaps

- Dual promote (D-05): documented in `promote_to_evidence` + `evidence_inspect`; keep enforced
- Docs sync: AGENTS/clinerules/routing must match count **72** (gate P0)
- Possible schema drift: `assistant_knowledge` bridge columns vs migration
- Phase 3+4 memory/bootstrap **code landed** 2026-08-06; formal production-gate Done still open until checklist sign-off
- Ops: apply `2026-08-06_memory_hybrid.sql` on runtime DB — see [`MCP_MEMORY_MIGRATION_OPS.md`](../../mcp/MCP_MEMORY_MIGRATION_OPS.md)
- Phase 6 packaging **docs landed**; **PRODUCTION_READY ≠ YES** without PM sign-off

## New tools (planned / landed)

| Tool | Phase | Contract | Gate |
|------|-------|----------|------|
| `job_status` | **1** | `job_status/v1` facade + progress D-15 | tests + soft-deprecate meta + docs sync |
| `evidence_inspect` | **2** | `evidence_inspect/v1` freshness gate | conservative maySupportClaim + tests + docs |
| `project_ensure` | **3** | upsert + scaffold + `nextTools` (`project_ensure/v1`) | **code landed** (PM waived Phase 3 block 2026-08-06); formal gate Done still open |
| `memory_*` | **4** | Chronalyn-Hermes hybrid (`memory_retain/v1` …); checkpoint pointer resolve; forget default off | **code landed** 2026-08-06 — never PASS proof; formal Done open |

## Bootstrap contract (`project_ensure`)

1. Project baru → `project_ensure` dulu (bukan mkdir manual tebak)
2. Lalu `classify_project_context` / `project_brief`
3. Plan MD di path yang di-return
4. Manual MD = isi kerja setelah scaffold

## Memory contract (Chronalyn-Hermes policy)

```text
NORMAL TURN  -> memory_retain
CHECKPOINT   -> memory_checkpoint + evidence pointer (must resolve via evidence_inspect)
RECALL       -> memory_recall (no merge with evidence blob; mayTreatAsPassProof=false)
FAILOVER     -> checkpoint-only (optional later)
FORGET       -> memory_forget_plan / memory_forget_apply (HERMES_MEMORY_FORGET_ENABLED default off)
```

Schema: `architecture/db/migrations/2026-08-06_memory_hybrid.sql` → `memory_records` + `memory_outbox` (Postgres only; no SQLite).  
Apply ops: [`../../mcp/MCP_MEMORY_MIGRATION_OPS.md`](../../mcp/MCP_MEMORY_MIGRATION_OPS.md) (`psql -f`; no auto-migrate runner).  
`verification_level` = informational; trust = evidence pointer + promote path.  
Agents must **not** treat memory turns/checkpoints as PASS / current-state proof (D-07).  
`governance_memory_search` keeps `includeMemoryTurns=false` by default.

## Progress contract (D-15 — `job_status/v1`)

```json
{
  "jobId": "...",
  "status": "queued|running|succeeded|failed|cancelled|not_found",
  "percent": 0,
  "phase": "...",
  "message": "...",
  "terminal": false,
  "stopPolling": false,
  "pollIntervalMs": 5000,
  "lane": "composer|executor",
  "task": {},
  "progressEstimated": false,
  "errorCode": "not_found|cancel_unsupported|already_terminal"
}
```

Agent: `terminal` atau `stopPolling` → stop; `not_found` → jangan retry forever (percent null). Maps: `finished`→`succeeded`, `missing`→`not_found`.

## Dual promote (D-05)

- Composer/case → MCP `promote_to_evidence(caseId)`
- DB executor/advisor artifact rows → HTTP artifact promote
- Promote ≠ forever-true; use `evidence_inspect` then live checks for current-state

## Check-order (D-06)

See [`../TRIAD_AUDIT_SYNTHESIS.md`](../TRIAD_AUDIT_SYNTHESIS.md) + Agent B playbooks. Live `repo_*` before old evidence for current-state claims.

## Triad audit slot

| Agent | Output path | Status |
|-------|-------------|--------|
| A UX/combine | `runtime/evidence/mcp-os-audit/2026-08-06-triad/A_UX_COMBINE.md` | complete |
| B Evidence freshness | `.../B_EVIDENCE_FRESHNESS.md` | complete |
| C Synthesis judge | `.../C_SYNTHESIS_JUDGE.md` + `docs/plans/TRIAD_AUDIT_SYNTHESIS.md` | **complete / locked** |
| D Aggregator anti-halu | `.../D_AGENT_AGGREGATOR_ANTIHALU.md` + `D_P0_FIXES.md` | **complete** |
| E Production gap | `.../E_PRODUCTION_READY_GAP.md` | **complete** (initial PARTIAL) |
| E2 evidence_inspect | `.../E2_EVIDENCE_INSPECT_VERIFY.md` | **complete** |
| F PgBouncer / aggregator | `.../F_PGBOUNCER_MULTILLM_AMPAS.md` + `F_P0_AGGREGATOR_HARDEN.md` | **complete** (PgBouncer SKIP; P0 aggregator FIXED) |
| G Context truncation | `.../G_CONTEXT_TRUNCATION_COMPOSER.md` | **complete** (honesty fixed in code) |
| M Final production audit | `.../M_FINAL_PRODUCTION_AUDIT.md` | **PASS_WITH_GAPS** → ACHIEVED_CODE |
| Gate status | `.../GATE_STATUS_2026-08-06.md` | **ACHIEVED_CODE / PARTIAL_OPS** |
| Production gate | `docs/plans/HERMES_MCP_PRODUCTION_READY_GATE.md` | **PARTIAL_OPS** (not YES) |

## Phase checklist

Done = **production gate PASS** for that phase (not “MVP landed” / not “docs packaged”).

- [x] Phase 0 docs (this file)
- [x] Phase 0B triad audit lock → [`../TRIAD_AUDIT_SYNTHESIS.md`](../TRIAD_AUDIT_SYNTHESIS.md)
- [x] Phase 1 MCP surface — **code Done** (ACHIEVED_CODE); formal PM checklist sign-off still PARTIAL_OPS
- [x] Phase 2 evidence_inspect — **code Done**; formal Done checkbox PARTIAL_OPS
- [x] Phase 3 project_ensure — **code Done** (incl. graphify + context-snapshots scaffold)
- [x] Phase 4 memory hybrid — **code Done**; never as PASS proof; ops SQL on non-local envs residual
- [x] Phase 5 async progress — facade/`progressEstimated` + terminal honesty **code Done**; workUnits polish optional
- [x] Phase 6 packaging — **docs landed** + `MCP_LAYER_FOLDERS.md`. **Not** PRODUCTION_READY=YES without PM sign-off.

## Out of scope

- Chronalyn Python / SQLite
- Wajib Hindsight/Mnemosyne V1
- Full MCP `tasks/*` protocol methods
- Big-bang merge dual artifact registries
- Hard-delete browser/task tools
- Phase-1 `repo_diff` must-have / gate-composer merges
- Shipping MVP stubs that agents treat as truth
