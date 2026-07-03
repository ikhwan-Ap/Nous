# MCP Tool Routing Guide

Quick reference for Hermes MCP tool selection.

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

## Anti-Patterns

- Don't use `executor_pool` for analysis-only review.
- Don't use `composer_chain` for multi-role or per-file review.
- Don't use standalone `task_swarm`; public entry is `parallel_composer_chain(mode="file_review")`.
- Don't run executor without `allowedFiles`; dirty files outside scope block execution by design.
