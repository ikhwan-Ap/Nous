# MCP Tool Routing Guide

Quick reference for Hermes MCP tool selection.

**One-page happy path:** [`MCP_HAPPY_PATH.md`](./MCP_HAPPY_PATH.md) · **Surface vs plan:** [`MCP_SURFACE_VS_PLAN.md`](./MCP_SURFACE_VS_PLAN.md) · **Memory migrate ops:** [`MCP_MEMORY_MIGRATION_OPS.md`](./MCP_MEMORY_MIGRATION_OPS.md)

## Agent happy path (summary)

```txt
new project → project_ensure
           → detect_signal → classify_project_context → project_brief
           → work by lane (chat | analyze | execute; WORKER-FIRST: synthesize = chat/MEDIUM only)
           → job_status poll (stop on terminal/stopPolling; not_found ≠ success)
           → evidence_inspect → promote_to_evidence (if needed)
           → memory_checkpoint(pointer) → memory_recall (continuity only — never PASS proof)
```

Full detail + Do/Don't: [`MCP_HAPPY_PATH.md`](./MCP_HAPPY_PATH.md).

## Worker-first rule

Heavy PM work must run via **workers**, not direct LLM chat. Prefer `detect_signal.lane`:

| Lane | Use | Do not |
|------|-----|--------|
| `analyze` | `composer_chain` / `parallel_composer_chain` (gates if listed in preferredTools) | `synthesize_with_role` / `compose_context` alone |
| `execute` | `executor_pool` / `executor_dispatch` | Direct LLM to “selesaikan fitur” |
| `chat` | direct answer or `compose_context` + `synthesize_with_role` (single Q&A) | Same path for multi-file review / audits — escalate |

`detect_signal` returns `lane` + `oneLiner` + `preferredTools` + `avoidDirectLlm`. `compose_context` echoes those fields and warns when `avoidDirectLlm=true`. `synthesize_with_role` is MEDIUM/`chat` single-perspective only — not a worker substitute. Internal tiers (LIGHT…MECHANICAL) still returned for policy/hard-block.

### Complete pipeline deliverable

Not a chat essay. For finished heavy/mechanical work surface:

1. `job_status` (terminal / stopPolling)
2. Artifacts path under `projects/<slug>/runtime/evidence/`
3. `evidence_inspect` on that case/path/artifact
4. Optional `memory_checkpoint` pointer (continuity only)

## New project bootstrap — `project_ensure/v1`

**New project → call `project_ensure` first** (do not mkdir/guess manually). Then `classify_project_context` / `project_brief`.

```txt
project_ensure({ slug, displayName?, sourceRoot?, manualOverride? })
```

Behavior: upsert `projects` (+ `project_topic_sources`) with soft-fail `db: skipped|error` when no DB; **always** create idempotent tree under `projects/<slug>/` (`nous-workspace/`, `runtime/evidence/*`, `test/`); seed `WORKSPACE.md` only when missing; never delete existing plans/evidence. Second call → `created=false`, still returns playbook (`paths`, `nextTools`, `doNot`, `contract`).

## One Gate Mental Model

```txt
parallel_composer_chain = analysis/review/judge/planner lane
executor_pool            = physical execution lane
```

`parallel_composer_chain` can prepare executor packs through the planner role, but it does **not** edit files unless explicitly configured with patch application. Default: read-only.

## Recommended Unified Flow

```txt
parallel_composer_chain(
  mode=file_review|batch_audit|team_review|execution,
  judge=true,
  executor=true,
  pmApproved=true,
  allowedFiles=[...],
  approvalScope="...",
  commands=["npm run typecheck"]
)
```

Normal PM workflow uses one gate. Direct `executor_pool` remains available for low-level bounded execution/validation when the caller already owns task/scope/allowedFiles.

## Mode Matrix

| Need | Tool call | What it does | Judge timing | Output |
|---|---|---|---|---|
| Per-file granular review | `parallel_composer_chain(mode="file_review")` | Splits targets into file tasks, runs roles per file, model-slot spread, per-file verdict | Per file, then aggregate | `tasks[]`, verdicts, allowed files, executor pack |
| Project-wide forensics | `parallel_composer_chain(mode="batch_audit")` | Scans many files in batches for systemic issues | Per batch + optional final consolidation | normalized findings, risk map, optional executor pack |
| Multi-role planning/review | `parallel_composer_chain(mode="team_review"|"execution")` | Runs architect/planner/reviewer/audit over same context | After role aggregation; audit judge on conflict | plan/review verdict + PM checkpoint |
| One-gate execute/validate | `parallel_composer_chain(..., executor=true, commands=[...])` | Runs composer/judge then internal executor_pool | Mode judge, then Worker Judge | composer verdict + executor result |
| Direct low-level execution | `executor_pool` | Replacement for old delegate-task: bounded parallel worker engine, exact patches, or validation commands | Worker Judge after patch merge/commands | actual file changes + command results |

## `file_review`

Use when PM asks: "review these files", "cek per file", "multi-file granular".

Input:

```txt
targets[]
roles[] usually reviewer,audit,qa
concurrencyWindow / timeout
```

Behavior:

```txt
files -> task queue
(target, role) -> model slot
role outputs -> per-file judge
all file judges -> aggregate readiness
```

Contains:

- `target`
- role results
- `modelSlot`
- `actualModel`
- `attemptedModels`
- `fallbackUsed`
- per-file `judge`
- aggregate `executorPack.allowedFiles`

## `batch_audit`

Use when PM asks: "audit whole project", "forensics", "cari systemic issue", "scan banyak file".

Input:

```txt
includePaths / patterns / includeExtensions
batchSize
maxBatches
judgeMode=heuristic|llm|both
prepareExecutorPack=true when you want follow-up execution scope
```

Behavior:

```txt
repo files -> batches
batch reviewers/auditors -> normalized findings
batch judge -> consolidation judge optional
confirmed findings -> executor pack optional
```

Contains:

- batch findings
- severity/risk
- evidence paths
- judge verdict
- optional executor pack

## `executor_pool`

Use only when PM approves physical execution or validation.

Input:

```txt
pmApproved=true
approvalScope="short scope"
allowedFiles=[exact file boundaries]
patches[] OR externalWorkers=true OR commands[]
safeExecutor=true for commands
```

Behavior:

```txt
security boundary check
apply patches or run external worker edits
capture git diff
Worker Judge checks boundary/conflicts
run allowlisted validation commands
```

Executor writes real files when patches/external worker edits are present. It is not "JSON only"; JSON is only the worker contract/control envelope.

Allowlisted validation commands include:

```txt
npm test ...
npm run typecheck
npm run lint
npm run build
npx tsc --noEmit
```

## Judge Rules

| Judge | Where | When |
|---|---|---|
| Per-file judge | `file_review` | after roles finish for one file |
| Batch judge | `batch_audit` | after each batch |
| Consolidation judge | `batch_audit` | after all batches when enabled |
| Fusion/audit judge | `parallel_composer_chain` | when role outputs conflict |
| Worker Judge | `executor_pool` | after patch merge / before final pass |

## Job status (default poller) — `job_status/v1`

Prefer `job_status` for composer/executor poll, list, and composer cancel. Dispatch returns `statusTool: "job_status"` — always poll `job_status`; ignore any legacy `statusTool` (`parallel_composer_status` / `executor_status`) on old in-flight jobs.

```txt
job_status({ jobId, kind: "auto"|"composer"|"executor", mode: "status"|"list", action: "status"|"cancel" })
```

**Aggregator contract:**
- Poll `job_status` only for default agents.
- Stop when `terminal === true` OR `stopPolling === true`.
- `status === "not_found"` is terminal absence — **not success** (percent is null; do not treat as completed).
- When `progressEstimated === true`, percent is time-estimated — **not** measured completion %. Aggregators MUST NOT narrate “N% done” as real progress; wait for `terminal`/`workUnits`.
- Soft-deprecate direct `executor_list` and default use of separate `parallel_composer_status`/`executor_status` (power users only). Soft-deprecate `browser_*` / `task_*` for default agents (tools stay registered).

Agent-facing fields: `status` (`finished`→`succeeded`, `missing`→`not_found`), `percent`, `progressEstimated`, `phase`, `message`, `terminal`, `stopPolling`, `pollIntervalMs`, `lane`, `task`, optional `errorCode` (`not_found`|`cancel_unsupported`|`already_terminal`).

**Tool count single truth:** `REGISTERED_TOOL_COUNT` = **74** in `architecture/src/mcp/tool-schemas.ts`. Soft-deprecate set size = **23**. Never soft-deprecate `critique_answer` / `retrieval_failure_message`. Structure: `graphify_status` / `graphify_query` (not soft-deprecated; never PASS proof; never write `memory_*`).

## Context truncation honesty

Composer may clip file evidence (`maxFileChars`, cumulative budget) or pack-trim (`maxContextChars` / `prioritizedTrim`). Results surface:

- `contextTruncated: true`
- `degraded: true`
- `clippedPaths[]`
- aggregate verdict `PASS_WITH_GAPS` (not clean `PASS`)

**Rule:** If any of those are set, do **not** trust the verdict; do **not** auto-promote. Re-run with smaller `targets` or higher `maxFileChars` / `maxContextChars` after PM approve. Async `dispatch=true` for **team_review/execution** freezes pack(+scan) to `projects/<slug>/runtime/evidence/context-snapshots/` and returns `contextLock.frozen=true` + `digest` + `snapshotPath` when freeze succeeds (runner loads snapshot; no live rebuild). Freeze failure or `file_review`/`batch_audit` → honest `frozen=false`. Snapshot `contextTruncated` propagates. Residual: route metadata / optional evidenceWorkers may still be live — revalidate with `repo_*` for current-state claims.

## Dual promote (one-liner)

Composer/case evidence → MCP `promote_to_evidence(caseId)`. DB executor/advisor artifact rows → HTTP `promoteToKnowledge` (artifact promote API). Promote ≠ forever-true; revalidate for current-state claims. Do not use `promote_to_evidence` for DB executor/advisor rows.

## Evidence inspect (freshness gate)

Read-only classify for path/caseId/artifactId under `projects/`:

```txt
evidence_inspect({ caseId?, path?, artifactId?, projectSlug?, claimClass? })  # at least one id/path; claimClass default current_state
```

Contract: `evidence_inspect/v1`. Returns `freshness` (`fresh|stale_risk|historical_only|missing`), `claimClass`, `maySupportClaim`, always `mustRevalidate=true`, plus `recommendedCheckOrder` and `dualPromoteHint`. Does **not** live-verify — follow `recommendedCheckOrder` (`repo_*`, `quiet_decision_lookup`, `job_status`, …).

**Current-state claims (default):** `maySupportClaim=false` until a fresh `repo_*` (or other live tool in `recommendedCheckOrder`) revalidates — promote/inspect alone never prove “now”. Use `claimClass=historical|planning` only when citing past case/decision support (still not forever-true).

## Check-order

Current-state claims: live `repo_*` first; old evidence is resume-only. Call `evidence_inspect` before treating promoted evidence as support. Full playbooks / precedence: `docs/plans/TRIAD_AUDIT_SYNTHESIS.md` (D-06/D-14).

## Memory hybrid (Phase 4 — Chronalyn-Hermes, Postgres)

Continuity only — **never** treat as live PASS / current-state proof. Live claims still need `repo_*` / `evidence_inspect` (`claimClass`). Migration: `architecture/db/migrations/2026-08-06_memory_hybrid.sql` — apply with `psql -f` (no auto-migrate runner); see [`MCP_MEMORY_MIGRATION_OPS.md`](./MCP_MEMORY_MIGRATION_OPS.md).

```txt
NORMAL TURN  -> memory_retain({ content, projectSlug?, sessionId? })
CHECKPOINT   -> memory_checkpoint({ content, path|caseId|artifactId, ... })  # REJECT if pointer missing/unresolved
RECALL       -> memory_recall({ query?, kind?, limit? })  # mayTreatAsPassProof=false; no evidence blob merge
STATUS       -> memory_status({ projectSlug? })  # counts + outbox lag
FORGET       -> memory_forget_plan / memory_forget_apply  # default OFF (HERMES_MEMORY_FORGET_ENABLED)
```

- `verification_level` = informational; trust = evidence pointer + promote path (not memory itself).
- Soft-fail `db: skipped` without `HERMES_DATABASE_URL` (like other DB tools).
- `governance_memory_search(..., includeMemoryTurns?)` — default **false**; when true, turns tagged continuity-only.

## Anti-Patterns

- Don't mkdir/guess `projects/<slug>/nous-workspace` for a new project — call `project_ensure` first.
- Don't use `synthesize_with_role` / `compose_context` alone for HEAVY/CRITICAL/MECHANICAL, multi-file review, audits, or “selesaikan fitur” — use composer/executor workers.
- Don't use `executor_pool` for analysis-only review.
- Don't use `composer_chain` for multi-role or per-file review.
- Don't use standalone `task_swarm`; public entry is `parallel_composer_chain(mode="file_review")`.
- Don't run executor without `allowedFiles`; dirty files outside scope block execution by design.
- Don't poll with `executor_list` / bare status tools when `job_status` covers the need.
- Don't treat `job_status` `not_found` or estimated `percent` as job success.
- Don't treat `contextTruncated` / `PASS_WITH_GAPS` / `degraded` as a clean PASS or auto-promote candidate.
- Don't treat `memory_retain` / `memory_checkpoint` / `memory_recall` hits as PASS or current-state proof.
- Don't call `memory_checkpoint` without a resolvable evidence pointer (`path` / `caseId` / `artifactId`).
- Don't deliver a chat essay as the heavy-work result — use `job_status` + artifacts + `evidence_inspect` (+ optional checkpoint).
