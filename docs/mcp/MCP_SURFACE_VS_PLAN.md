# MCP Surface vs Plan (Phase 6 packaging snapshot)

**Date:** 2026-08-06  
**Live truth:** `architecture/src/mcp/tool-schemas.ts` → `REGISTERED_TOOL_COUNT` / `TOOLS.length`  
**PRODUCTION_READY:** **PARTIAL** — do **not** mark YES without PM checklist sign-off

## Counts

| Metric | Live | Notes |
|--------|------|-------|
| Registered tools | **72** | Includes `job_status`, `evidence_inspect`, `project_ensure`, 6× `memory_*` |
| Soft-deprecated (`SOFT_DEPRECATED_TOOLS`) | **23** | browser 12 + task 9 + `executor_list` + `feedback_rules` (docs historically said 22 — **live = 23**) |
| Anti-halu Core (never soft-deprecate) | 2 | `critique_answer`, `retrieval_failure_message` |

## Phase landings

| Phase | Code | Docs/tests | Formal gate Done | Notes |
|-------|------|------------|------------------|-------|
| 0 / 0B | n/a | yes | locked triad | `TRIAD_AUDIT_SYNTHESIS.md` |
| 1 `job_status` + soft-deprecate | landed | landed | **OPEN** (PARTIAL) | P1-F12 sign-off |
| 2 `evidence_inspect` | landed | landed | **OPEN** (PARTIAL) | P2-F07 sign-off |
| 3 `project_ensure` | landed | landed | **OPEN** | PM waived wait-for-gate; not auto-Done |
| 4 `memory_*` hybrid | landed | landed | **OPEN** | migration ops required for live DB |
| 5 async progress | partial | — | open | facade/progressEstimated landed; further polish backlog |
| 6 packaging / happy-path | **docs landed** | this snapshot | **OPEN** | happy path + ops + surface map; not PRODUCTION_READY=YES |

## New tools (plan → surface)

| Tool / group | Plan phase | Surface | Contract |
|--------------|------------|---------|----------|
| `job_status` | 1 | registered | `job_status/v1` |
| `evidence_inspect` | 2 | registered | `evidence_inspect/v1` |
| `project_ensure` | 3 | registered | `project_ensure/v1` |
| `memory_retain` … `memory_forget_apply` (6) | 4 | registered | `memory_*/v1` |

## Soft-deprecate inventory (keep registered)

| Group | Count | Prefer |
|-------|------:|--------|
| `browser_*` | 12 | only when PM asks browser evidence |
| `task_*` | 9 | `job_status` for job poll mental model |
| `executor_list` | 1 | `job_status` mode=list |
| `feedback_rules` | 1 | PM-only |

## Packaging artifacts (Phase 6)

| Artifact | Path |
|----------|------|
| Happy path | [`MCP_HAPPY_PATH.md`](./MCP_HAPPY_PATH.md) |
| Routing guide | [`MCP_TOOL_ROUTING_GUIDE.md`](./MCP_TOOL_ROUTING_GUIDE.md) |
| Memory migrate ops | [`MCP_MEMORY_MIGRATION_OPS.md`](./MCP_MEMORY_MIGRATION_OPS.md) |
| Master plan | [`../plans/achieved/HERMES_MCP_EVIDENCE_MEMORY_OS_PLAN.md`](../plans/achieved/HERMES_MCP_EVIDENCE_MEMORY_OS_PLAN.md) |
| Production gate | [`../plans/HERMES_MCP_PRODUCTION_READY_GATE.md`](../plans/HERMES_MCP_PRODUCTION_READY_GATE.md) |
| Gate status | `projects/hermes/runtime/evidence/mcp-os-audit/2026-08-06-triad/GATE_STATUS_2026-08-06.md` |
| Remaining backlog | `.../REMAINING_BACKLOG.md` |

## Blockers for formal PRODUCTION_READY=YES

1. **PM formal checklist sign-off** for Phase 1–4 Done (reject MVP language).
2. **F-LLM-07** async context freeze — **CLOSED (code)** for team_review/execution/file_review/batch_audit (disk snapshot + `scan.fileBlocks` + runner load). Residual: mission/route live; evidenceWorkers disabled under freeze — see G_CONTEXT.
3. **Ops:** apply `2026-08-06_memory_hybrid.sql` on runtime Postgres before claiming live memory hybrid.
4. Phase 5 polish / any remaining aggregator integration smokes PM wants on the gate.

Code quality for Phases 1–4 is strong; **honesty rule:** landed ≠ PRODUCTION_READY=YES.
