# Hermes Executor Pool Gap Priority Plan

Status: achieved for MVP; follow-ups tracked below
Created: 2026-06-25
Owner: PM
Scope: Hermes v2, MCP governance, external worker lane

## Context

`executor_pool` is the replacement for Cline `delegate_task`.

It is not a deterministic no-LLM worker pool. It is an external worker LLM lane:

- multiple LLM workers can run in parallel
- workers may use OpenCode / Claude Code / future external tools
- worker outputs must follow a strict JSON contract
- Hermes applies safety, PM gate, allowed files, project lock, conflict checks
- Composer lane remains separate for analysis, review, audit, planning

## Target Semantics

### Composer Lane

Tools:

- `composer_chain`
- `parallel_composer_chain`

Purpose:

- architecture
- planning
- audit
- review
- role conflict resolution
- PM-facing evidence synthesis

Do not use this lane for bulk mechanical file edits when the task can be split to workers.

### Executor Pool Lane

Tool:

- `executor_pool`

Purpose:

- external LLM worker batch execution
- mechanical or semi-mechanical file transformation
- multi-worker replacement for `delegate_task`
- strict output contract
- bounded patch application only after PM approval

Executor pool is allowed to use LLM workers. The deterministic part is the gate, merge, allowedFiles filter, patch application, command allowlist, and conflict reporting.

## Current State

Implemented:

- external worker runtime helpers in `lib/external-worker.ts`
- strict worker JSON contract in `lib/worker-contract.ts`
- safe command allowlist in `runSafeExecutorCommands`
- allowedFiles-only patch apply in `applyWorkerPatches`
- advisor queue and project lock in `hermes-v2-server.ts`
- external worker dashboard/status endpoints
- `parallel_composer_chain` accepts executor-related flags
- `.clinerules` already declares Composer lane vs Executor lane
- MCP tool `executor_pool` in `architecture/scripts/hermes/hermes-mcp-server.ts`
- `SIGNAL_MECHANICAL` routing to `executor_pool`
- first-class `workerJudge` output on executor pool results
- dedicated HTTP endpoint `POST /api/executor-pool/run`
- minimal DB persistence for `executor_jobs`, `artifact_registry`, and `artifact_events`

Follow-ups not blocking MVP:

- dashboard executor job UI
- retention/promotion cleanup job for artifacts
- stronger Worker Judge overlap detection and per-worker verdict aggregation
- long-running async executor queue separate from direct HTTP execution

## Priority 0: Naming And Policy Alignment

Status: achieved.

Goal: stop semantic drift before coding.

Tasks:

- Update docs/rules wording from deterministic worker to external LLM worker lane.
- Keep deterministic claims only for validation/apply/merge steps.
- Decide max worker count: current implementation clamps to 8; rules mention 10.
- Recommended: standardize to 8 for now because code already enforces it.

Acceptance:

- `.clinerules` says `executor_pool = external LLM worker lane` or equivalent.
- No doc claims worker itself is non-LLM deterministic.
- Max worker count consistent across docs and code.

## Priority 1: Add SIGNAL_MECHANICAL

Status: achieved.

Goal: mechanical tasks route to executor pool instead of critical/composer by default.

Files:

- `architecture/scripts/hermes/lib/signal-detector.ts`
- `architecture/scripts/hermes/lib/signal-rules.ts`
- `architecture/scripts/hermes/lib/__tests__/signal-policy.test.ts`

Tasks:

- Add `SIGNAL_MECHANICAL` to `SignalTier`.
- Add handler value, e.g. `executor_pool`.
- Add priority between `SIGNAL_HEAVY` and `SIGNAL_CRITICAL`, or special-case before generic execution.
- Add rules for prompts like:
  - `convert 8 select to shadcn Select in 4 files`
  - `replace pattern across files`
  - `rename import in allowed files`
  - `apply same template to multiple components`
- Ensure high-risk domains still override to `SIGNAL_CRITICAL`.

Acceptance:

- `detect_signal` can return `SIGNAL_MECHANICAL`.
- Payment/RBAC/tenant/stock/schema tasks still return `SIGNAL_CRITICAL`.
- Small talk still returns `SIGNAL_LIGHT`.

## Priority 2: Expose MCP Tool `executor_pool`

Status: achieved.

Goal: `.clinerules` references a real MCP tool.

File:

- `architecture/scripts/hermes/hermes-mcp-server.ts`

Proposed input schema:

```json
{
  "question": "string",
  "pmApproved": true,
  "approvalScope": "string",
  "allowedFiles": ["relative/path.ts"],
  "workerCount": 2,
  "safeExecutor": false,
  "applyPatches": false,
  "strictWorkerJson": true,
  "externalWorkers": true,
  "projectSlug": "my-monorepo"
}
```

Tasks:

- Add tool definition to `TOOLS`.
- Add handler case `executor_pool`.
- Require:
  - `pmApproved === true`
  - non-empty `approvalScope`
  - non-empty `allowedFiles` if `applyPatches=true`
  - `strictWorkerJson=true`
  - `externalWorkers=true`
- Reject if missing gate fields.
- Internally dispatch to Hermes v2 advisor execution path or `runAdvisorLoop`.
- Return job id / summary / worker statuses / conflict report.

Acceptance:

- MCP list includes `executor_pool`.
- Calling without PM gate returns clear refusal.
- Calling with gate creates executor job.

## Priority 3: Worker Judge First-Class Output

Status: achieved for MVP. Stronger overlap/low-confidence aggregation remains follow-up.

Goal: executor pool returns merge/conflict status explicitly.

Files:

- `architecture/scripts/hermes/lib/worker-contract.ts`
- `architecture/scripts/hermes/lib/advisor-loop.ts`
- possible new file: `architecture/scripts/hermes/lib/executor-pool.ts`

Tasks:

- Aggregate worker contracts.
- Detect:
  - same file edited by multiple workers
  - overlapping `oldString` patches
  - conflicting verdicts
  - low confidence
  - `needsJudge=true`
  - commands outside allowlist
  - patches outside allowedFiles
- Return `workerJudge` object:
  - `verdict`: `clean | needs_pm_review | conflict | blocked`
  - `conflicts`: array
  - `appliedPatches`: array
  - `rejectedPatches`: array
  - `commands`: array

Acceptance:

- Conflict does not auto-fix.
- Clean result is commit-ready but not auto-committed.
- PM sees exact files and blocked reasons.

## Priority 4: Runtime API Alignment

Status: achieved for MVP with dedicated `POST /api/executor-pool/run` endpoint. MCP and HTTP both dispatch through `runExecutorPool()`; advisor queue remains separate.

Goal: Hermes v2 HTTP and MCP share the same semantics.

Files:

- `architecture/scripts/hermes/hermes-v2-server.ts`
- `architecture/scripts/hermes/hermes-mcp-server.ts`

Options:

- Option A: `executor_pool` MCP calls `/api/advisor/run` with executor-only roles.
- Option B: create `/api/executor-pool/run` as a dedicated endpoint.

Recommendation:

- Start with Option A for minimal implementation.
- Later split to Option B if dashboard needs a separate executor page.

Acceptance:

- One implementation path for PM gates and project lock.
- No duplicated patch safety logic.

## Priority 4B: Durable Executor Pool Metadata

Status: achieved for MVP.

Files:

- `architecture/scripts/hermes/lib/executor-persistence.ts`
- `architecture/scripts/hermes/hermes-v2-server.ts`

Implemented:

- Lazy-create `executor_jobs`
- Lazy-create `artifact_registry`
- Lazy-create `artifact_events`
- Persist direct HTTP executor pool result after run
- Record generated artifact paths with lifecycle state `generated`

Follow-ups:

- migrate schema into formal SQL migration
- persist MCP executor_pool runs directly or route MCP through HTTP endpoint
- artifact digest/retention metadata
- promotion/expiration events

## Priority 5: Tests

Status: achieved for core executor path; MCP schema-specific test remains follow-up.

Goal: prevent regression.

Tests:

- signal policy test for `SIGNAL_MECHANICAL`
- MCP schema/tool list test for `executor_pool`
- gate refusal test without PM approval
- allowedFiles rejection test
- worker judge conflict test
- smoke test with `applyPatches=false` artifact-only mode

Suggested commands:

```bash
npm run typecheck
npm test -- signal-policy
npm test -- advisor-loop
```

Adjust commands to existing Hermes scripts.

## Priority 6: Docs Cleanup

Status: achieved for Hermes docs and `my-monorepo/.clinerules` alignment.

Goal: remove obsolete Cline draft confusion.

Tasks:

- Keep this plan under `docs/plans`.
- Remove misplaced draft under `my-monorepo/Hermes/executor-pool`.
- Update `.clinerules` only after implementation starts.
- Add short quickstart after MCP tool exists.

## Proposed Execution Order

1. Policy wording cleanup.
2. Add `SIGNAL_MECHANICAL` type/rules/tests.
3. Add MCP `executor_pool` schema + gated handler.
4. Reuse advisor loop for first implementation.
5. Add worker judge object.
6. Add tests.
7. Update `.clinerules` final wording.

## Open Decisions

Status: resolved for MVP.

- Max workers: 8.
- Dedicated `/api/executor-pool/run`: implemented.
- Executor pool requires explicit PM gate and allowed files before patch execution.
- Critical override remains higher priority than `SIGNAL_MECHANICAL`.

Recommendation:

- Max workers: 8.
- API: dedicated executor endpoint for MVP.
- Default: no execution without PM gate.
- Critical override: yes, high-risk domains always critical.
