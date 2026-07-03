# Hermes Composer/Parallel Consolidation Plan

Date: 2026-07-02
Status: ACHIEVED
Completed: 2026-07-03
Source: deep investigation + PM direction during Phase 6 completion session

## Context

After Phase 6 (decision candidates) completion, deep investigation revealed structural gaps in the composer/parallel/forensics/executor pipeline. Current state has 3 separate paths that duplicate logic and confuse LLM consumers.

## Problem Statement

### Current Architecture (Fragmented)

```
parallel_composer_chain (mode=team_review/execution)
├── appendScannedEvidence() → git ls-files → TRACKED FILES ONLY
├── roles parallel (blind LLM calls, no tools)
├── aggregate results
└── NO forensics, NO auto-executor

parallel_composer_chain (mode=batch_audit) → SEPARATE PATH
├── runProjectForensicsScan()
│   ├── scanProjectFiles() → git ls-files → TRACKED FILES ONLY
│   ├── roles parallel per batch
│   ├── judgeBatch() + composerJudgeBatch()
│   └── buildPatchPlan() + buildExecutorTaskPack()
└── OUTPUT executorTaskPack but NO auto-wire to executor_pool

task_swarm → THIRD SEPARATE TOOL
├── per-file task parallel
├── task judge per file
├── aggregate: executorReady
└── NO auto-wire to executor_pool
```

### Why This Is Broken

1. **3 tools, 3 paths, same domain** — LLMs don't know which to pick
2. **MCP descriptions too vague** — no "when to use" / "when NOT to use"
3. **Forensics functions isolated** — `extractFindings()`, `judgeBatch()`, `buildPatchPlan()` only accessible via `batch_audit` mode
4. **Judge → Executor not auto-wired** — judge says "executorReady=true" but Nous has to manually call executor_pool
5. **`git ls-files` blind to untracked** — new/modified files not yet staged are invisible to all scan paths
6. **Composer roles = blind LLM** — can't invoke tools, can't fetch missing evidence

## Confirmed Gaps

### G1: file-scanner.ts only reads tracked files

- `repoListFiles()` uses `git ls-files` — returns only committed/staged files
- Untracked files (new implementations, migrations, tests) invisible
- All 3 paths affected: parallel_composer, batch_audit, task_swarm

**Fix:** When `targets` are explicitly specified, bypass `git ls-files` → use `fs.existsSync()` + `readFileSync()` directly. Git discovery only for wildcard/pattern-based scans.

**Effort:** 15 min. Zero risk.

### G2: Forensics functions not reused in normal mode

- `parallel_composer_chain(mode=team_review/execution)` builds context via `buildRichContext()` + `appendScannedEvidence()` — no structured findings, no judge, no patch plan
- `batch_audit` has all of this but is a separate code path with different params/gating

**Fix:** Extract forensics primitives (`extractFindings`, `judgeBatch`, `buildPatchPlan`) as composable steps. Normal mode can opt-in via params (e.g. `judge: true`, `patchPlan: true`).

**Effort:** 2-3 hours. Medium complexity — need to not break existing batch_audit consumers.

### G3: Judge → Executor not auto-wired

- Both `batch_audit` and `task_swarm` produce `executorReady: true` + `executorTaskPack`
- But executor_pool requires separate manual call with `pmApproved + approvalScope + allowedFiles`
- PM gate is intentional, but the hand-off is broken (Nous doesn't always know to follow through)

**Fix:** When `executorReady=true` AND caller passed `pmApproved=true` + `approvalScope` + `allowedFiles`: auto-dispatch to executor_pool. Otherwise return `executorTaskPack` with instructions.

**Effort:** 1-2 hours. PM gate stays, just remove manual hand-off gap.

### G4: Tool consolidation needed

Current surface area for same domain:
- `parallel_composer_chain` (3 modes)
- `task_swarm` (separate tool)
- `composer_chain` (single role)
- `executor_pool` (execution)

**Fix:** Consolidate into 1 portal with clear modes:
- `analysis` — light, roles parallel, no file scan (current team_review/execution)
- `file_review` — forensics: scan targets → roles → judge → patch plan (current batch_audit + task_swarm merged)
- `execution` — file_review + auto-wire executor when judge passes

`task_swarm` becomes a granularity option inside `file_review` (per-file = swarm behavior, batched = forensics behavior).

`composer_chain` stays as-is for single-role simple queries.

**Effort:** 4-6 hours. High complexity — requires schema migration, handler rewrite, AGENTS.md update.

### G5: MCP tool descriptions/docs insufficient

- No README or routing guide for MCP consumers
- Descriptions are 1-line summaries, no "when to use" / "when NOT to use"
- LLMs guess wrong, follow blindly, or skip tools entirely

**Fix:**
1. Add `docs/mcp/MCP_TOOL_ROUTING_GUIDE.md` — canonical routing logic
2. Improve schema descriptions with use-case guidance
3. Update AGENTS.md Rule 8 routing table

**Effort:** 1-2 hours. Documentation only.

### G6: Composer roles are blind LLM calls

- Roles receive pre-built context string, cannot fetch additional evidence
- If context is incomplete (G1), roles just say "kurang evidence"
- External workers (opencode/claude-code) have full tools but only available in executor lane

**Fix:** Composer roles can dispatch read-only external evidence workers before LLM answer when `evidenceWorkers=true`.

Production guardrails:
- Clean git tree required before dispatch.
- Worker prompt forbids edit/create/delete/move/stage/commit/mutation.
- Allowed scope is evidence only: file reads/search + git status/log/diff inspection.
- Worker output is appended as context only when exit=0 and git tree stays clean.
- Timeout/count/tool caps exposed via MCP: `evidenceWorkerTimeoutMs`, `evidenceWorkerCount`, `evidenceWorkerTools`.
- Artifact metadata records worker count + summary.

**Status:** DONE 2026-07-03.

## Execution Order

### Phase A — Quick Wins (30 min)

| Item | Fix | Risk |
|------|-----|------|
| G1 | `file-scanner.ts` fs fallback for explicit targets | Zero |
| G5 partial | Improve MCP schema descriptions | Zero |

### Phase B — Forensics Integration (3-4 hours)

| Item | Fix | Risk |
|------|-----|------|
| G2 | Extract forensics primitives, make composable | Low |
| G3 | Auto-wire judge→executor when pmApproved + executorReady | Low |

### Phase C — Consolidation (4-6 hours)

| Item | Fix | Risk |
|------|-----|------|
| G4 | Merge task_swarm into parallel_composer_chain as mode option | Medium |
| G4 | Remove batch_audit as separate mode, merge into file_review | Medium |
| G5 full | MCP routing guide + AGENTS.md update | Low |

### Phase D — Production Evidence Workers — DONE

| Item | Fix | Risk |
|------|-----|------|
| G6 | Read-only external worker evidence gathering for composer roles | Medium, mitigated by clean-tree + no-write guardrails |

## PM Decisions Needed

1. Consolidate to 1 portal now or keep backward compat and add later?
2. Auto-wire executor when judge passes — acceptable or always manual PM step?
3. task_swarm deprecation timeline — merge now or keep parallel?
4. External worker evidence gathering — Phase D or skip entirely?

## Risk Assessment

- Phase A: zero regression, pure additive fix
- Phase B: low risk, forensics functions already work in batch_audit
- Phase C: medium risk — existing AGENTS.md references batch_audit, task_swarm; LLMs may have cached behavior. Needs migration period.
- Phase D: implemented behind explicit `evidenceWorkers=true`; no-write prompt + clean-tree verification blocks mutation leakage

## Size Assessment

Total estimated: ~12-16 hours across phases.
This is a significant refactor but NOT overkill — it's consolidation of 3 duplicated paths into 1 clean portal. The code already exists, it just needs re-wiring.

Current package size context:
- `composer-chain.ts`: 875 lines
- `project-forensics.ts`: 371 lines
- `task-swarm.ts`: 475 lines
- `executor-pool.ts`: 390 lines
- `external-worker.ts`: 419 lines
- `advisor-loop.ts`: 650 lines

After consolidation: forensics + task_swarm logic absorbed into composer-chain or shared module. Net reduction ~200-400 lines.
