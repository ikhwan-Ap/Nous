# Nous Documentation

Current product documentation. The root [README](../README.md) carries setup and a short status table; the detailed status and delivery-wave log is in [`STATUS.md`](STATUS.md); this index lists the supporting documents. The 2026 execution history is kept as a read-only archive and is not authoritative.

## Product

| Document | Purpose |
|---|---|
| `product/NOUS_LIVING_PRD.md` | Product intent, boundaries, moat hypothesis, success measures |
| `product/NOUS_DEFINITION_OF_DONE.md` | Acceptance contract and evidence ladder |
| `STATUS.md` | Detailed checkpoint/SHA status log and delivery-wave record (moved from the top of the root README) |

## Architecture

| Document | Purpose |
|---|---|
| `architecture/NOUS_LIVING_ARCHITECTURE.md` | Current runtime architecture reference |
| `architecture/NOUS_MULTI_PROJECT_CONTINUITY.md` | Multi-project continuity, workspace boundaries, outage, and worker scheduling |
| `architecture/NOUS_EVIDENCE_SPEC.md` | Evidence deduplication, claim anchors, authority, confidentiality, invalidation, and supersession specification |
| `architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md` | Multi-project mission interpretation, typed knowledge identity/granularity/freshness, and decision authority specification |
| `architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md` | Deterministic context compiler, L1/L2 compiled-context cache, and Graphify structural integration specification |

## MCP reference

| Document | Purpose |
|---|---|
| `mcp/MCP_LAYER_FOLDERS.md` | Workspace folder layout for agent-owned directories |

## Plans

| Document | Purpose |
|---|---|
| `plans/NOUS_MASTER_PLAN.md` | Active execution plan, lane status, and ratified constraints |
| `plans/archive/NOUS_MASTER_PLAN_HISTORY_2026.md` | Read-only archive of completed 2026 checkpoint and slice logs |
| `plans/lanes/EIGHT_GAP_LANE.md` | Eight-gap lane tracker |
| `carbon-plan/PLAN.md` | Carbon work-package plan (WP-01..WP-18); `SCHEDULE.md`, `REPORT-TEMPLATE.md`, per-package `WP-*.md`, and owner decisions under `inputs/` |
| `carbon-plan/inputs/adit-oq7-waiver.md` | Owner waiver of `OQ-7` (2026-12-08 05:10 WIB): mock-only proof accepted for `WP-05`/`US-09`; live grok smoke deferred |
| `t3-comparison.md` | Comparison notes against t3code |

## Local operations

| Document | Purpose |
|---|---|
| `../scripts/acceptance/README.md` | Guarded disposable PostgreSQL acceptance |

## Contracts

| Document | Purpose |
|---|---|
| `plans/contracts/NOUS_LIFECYCLE_CONTRACT_V1.md` | Lifecycle contract (v1) |
| `plans/contracts/CLAUDE_CODE_HOST_ADAPTER_V1.md` | Frozen Claude hook/event reference contract |
| `plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md` | H0 Tauri/Rust operation, ownership, transient transport, identity, recovery, and acceptance baseline (partially implemented: the ACP desk, supervisor, and Golden-Path proof are on `main`; the "Host PTY Diagnostics" pane binds the server-admitted execution, and V2 start admission plus `SessionStart` task-context pickup are implemented; still open: PTY resume (`resume_unavailable`), live Claude CLI PTY consumed-byte proof, crash-recovery proof, and expansion delivery) |
| `plans/contracts/NOUS_ACP_DESK_VS_HOST_CONTROL.md` | Decision record separating the ACP desk from the H0 host-control path |
| `plans/contracts/NOUS_ARTIFACT_POINTER_V1.md` | Artifact pointer contract |
