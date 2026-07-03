# Hermes Runtime Project Scope + Graphify/Svelte Gap Plan

Status: PARTIAL IMPLEMENTED / LIVE_SMOKE_DONE / RUNTIME_AUDIT_MIGRATION_CLI_ADDED
Owner: PM + opencode
Date: 2026-07-03
Mode: implementation in progress; runtime audit ledger migration implemented, broader artifacts/evidence migration still pending

## 0. Why this exists

PM observed from Svelte `/control`:

- project folder import can show success but project is not immediately usable/listed everywhere.
- Graphify build is not obvious after import; build/import/list feel disconnected.
- runtime state feels mixed/global instead of clearly per project.
- `audit/ledger.jsonl` is global; PM expects project-scoped runtime/ledger under `projects/<slug>/...` or equivalent per-project boundary.
- legacy `architecture/src/dashboard/*` is not active UI; active UI is Svelte under `src/`.

This plan captures the gap for review before any fix.

## 1. Current evidence

| Area | Current behavior | Evidence |
|---|---|---|
| Active UI | Svelte app is active dashboard/control UI. | `src/App.svelte`, `src/components/tabs/ControlRoom.svelte`, `src/components/tabs/Graphify.svelte`, `src/components/control-room/ImportProjectCard.svelte` |
| Legacy UI | Old dashboard exists but should not be patched for this issue. | `architecture/src/dashboard/dashboard.js` |
| Project import | Svelte import calls `/api/projects/import-path`. | `ImportProjectCard.svelte` |
| Project switcher | Header project list loads `/api/project`, while Control Room loads `/api/projects`. | `src/App.svelte`, `ControlRoom.svelte` |
| Graphify build | Svelte Graphify build calls `/api/projects/build-graphify`. | `Graphify.svelte`, `ControlRoom.svelte` |
| Build + register | Backend has `/api/projects/import-graphify` that builds and imports/registers. | `architecture/src/routes/project-intel-routes.ts` |
| Runtime artifacts | Generated runtime evidence/artifacts can land under global `Hermes/` paths, not clearly under project ownership. | `Hermes/evidence/*`, `Hermes/artifacts/*` |
| Audit ledger | New writes are project-scoped under `projects/<slug>/runtime/audit/ledger.jsonl`; `audit/ledger.jsonl` is regenerated as compat aggregate. Legacy backfill CLI added. | `control-room.ts`, `runtime:audit:migrate` |

## 2. Confirmed gaps

### G1 — Project list source mismatch

Svelte has two project-list APIs in use:

- `/api/project` returns `known` for header/project switcher.
- `/api/projects` returns `projects` for Graphify overview and Control Room import list.

Risk: after importing via `/api/projects/import-path`, one UI area can refresh while header/project switcher stays stale or reads a different shape/source.

### G2 — Import does not automatically build Graphify

`ImportProjectCard.svelte` imports metadata only via `/api/projects/import-path`.

Graphify build is a separate user action. That is valid architecturally, but UX currently makes it feel like import should make the project graph-ready.

### G3 — Build Graphify does not guarantee project registration

`/api/projects/build-graphify` builds graph for a slug/path, but does not necessarily register/import the project into the project DB/list.

Backend already has `/api/projects/import-graphify`, which does both:

1. build graph
2. build project metadata from path
3. import/register project
4. write audit/memory event

Gap: active Svelte UI does not route unknown/new project build through this combined endpoint.

### G4 — Runtime/global vs project state boundary is unclear

Current UI mixes:

- global Hermes health/runtime
- project-scoped metrics/session/audit/risk/Graphify
- global file ledger filtered by project

This makes PM unsure where runtime lives.

### G5 — Ledger is global file, not project-owned file

Current file ledger is global:

```txt
audit/ledger.jsonl
```

It includes `projectSlug`, and APIs filter it, but storage is not physically under:

```txt
projects/<slug>/...
```

PM leaning: make project-scoped runtime files canonical, then keep a generated/global aggregate only if needed for cross-project audit.

### G6 — `file_review` true model-slot parallel — CLOSED 2026-07-03

After dropping standalone MCP `task_swarm`, per-file review enters through:

```txt
parallel_composer_chain(mode=file_review)
```

Current internal engine behavior after patch:

```txt
15 files -> 15 tasks                         # yes
concurrencyWindow -> dynamic default         # yes: min(targets, model slots, provider cap)
explicit concurrencyWindow override          # yes
per task roles reviewer/audit/qa             # yes
per role model pool                          # yes
model spread across task slots               # yes, round-robin per target/role
scheduler metadata in output                 # yes: concurrencyWindow, targetCount, roleCount, modelSlotCount, providerCap
metadata per role result                     # yes: modelSlot, actualModel, attemptedModels, fallbackUsed
provider call cancellation on timeout        # still partial; chatWithMeta timeout exists, legacy chat path cannot cancel provider request
```

PM expectation:

```txt
15 files -> Hermes v2 scheduler -> task slots
slot 1 -> model A
slot 2 -> model B
slot 3 -> model C
slot 4 -> model D
fallback -> next available model/provider only when slot fails
judge -> aggregate result
```

Impact: without model-slot scheduling, a large file review can still bottleneck on the same primary model/provider and behave like delegated batch work rather than a real distributed LLM pool.

## 3. Proposed direction, not approved yet

### D1 — Make `projects/<slug>/runtime/*` the canonical runtime home — PARTIAL DONE 2026-07-03

Decision for next migration slice: runtime output should live with the project so the owner can answer "hasil runtime project ini di mana?" without chasing global folders.

Implemented first slice:

```txt
projects/<slug>/runtime/audit/ledger.jsonl   # canonical per-project audit ledger
audit/ledger.jsonl                           # regenerated compat aggregate
npm run runtime:audit:migrate                # backfill legacy global ledger
```

Remaining: project-scoped composer/evidence/artifact registry paths.

Proposed target layout:

```txt
projects/<slug>/
  runtime/
    audit/ledger.jsonl          # project-scoped audit/runtime events
    graphify.json               # graph status pointer + last build summary
    import.json                 # import/root/stack metadata
    sessions.json               # current/last session snapshot, if file mirror needed
    metrics.json                # token/runtime summary snapshot, if file mirror needed
  evidence/
    tool-outputs/               # project-scoped tool evidence
    composer/                   # composer/advisor evidence
    executor/                   # executor artifacts/index pointers
```

`Hermes/` should become transitional/internal only, then be deleted or reduced after migration.

Possible migration policy:

```txt
Phase 1: write project-scoped runtime files, keep old `Hermes/` writes for compatibility.
Phase 2: readers prefer `projects/<slug>/runtime/*`, fallback to old `Hermes/`.
Phase 3: stop new `Hermes/` writes.
Phase 4: delete/ignore old generated `Hermes/` after PM backup approval.
```

Decision: keep global audit as generated/compat aggregate, but make per-project runtime ledgers canonical after migration. Global readers should become aggregate readers, not primary writers.

Migration runbook:

```txt
# dry backup first: copy audit/ledger.jsonl + projects/*/runtime/audit/ledger.jsonl externally
npm run runtime:audit:migrate -- --fallback-project=hermes
npm test -- architecture/src/lib/__tests__/control-room.test.ts
npm run typecheck
```

Rollback:

```txt
# restore backed up audit/ledger.jsonl and projects/*/runtime/audit/ledger.jsonl
# rerun npm run runtime:audit:migrate only after verifying restored source
```

Migration is idempotent: repeated runs dedupe by timestamp/project/source/event/summary key.

### D2 — Normalize project list source — DONE 2026-07-03

Canonical Svelte project list endpoint:

```txt
GET /api/projects
```

Header `App.svelte` now reads the same endpoint as Control Room/Graphify and maps `name` to `label` for `ProjectSwitcher`.

### D3 — Make import/build lifecycle explicit in UI

Replace ambiguous buttons with lifecycle:

```txt
1. Detect path
2. Import/register project
3. Build Graphify
4. Activate project
```

For new path + Graphify action, call combined endpoint:

```txt
POST /api/projects/import-graphify
```

For existing registered project, call:

```txt
POST /api/projects/build-graphify
```

### D4 — Active project switch after import

After import/register success:

- set `activeProject` to imported slug
- refresh project list
- refresh Control Room + Graphify overview

No page reload unless needed.

### D5 — Add true model-slot scheduler for `file_review` — DONE 2026-07-03

`runTaskSwarm()` stays internal. Scheduling semantics used by `parallel_composer_chain(mode=file_review)`:

```txt
input targets[]
  -> sanitize targets
  -> create task queue
  -> create model slots from config/hermes-llm.json parallel.roles[role]
  -> compute dynamic concurrency = min(targets, model slots, provider cap)
  -> assign each (target, role) work item to a distinct model slot where possible
  -> run bounded concurrent work items
  -> fallback only for failed/empty/timeout slots
  -> per-target judge
  -> aggregate judge/readiness
```

Estimated depth:

| Layer | Impact | Notes |
|---|---|---|
| Internal scheduler | Medium | Add slot assignment/round-robin/provider-spread; keep existing target/role judge logic. |
| LLM client timeout | Medium/high | Current task timeout may not cancel provider calls; needs AbortSignal/chatWithMeta path if available. |
| MCP surface | Low | Public MCP already routes via `parallel_composer_chain(mode=file_review)`. |
| Artifacts | Low/medium | Store `modelSlot`, `actualModel`, `attemptedModels`, `fallbackUsed` per role result. |
| Tests | Medium | Need deterministic fake LLM tests for model distribution + fallback. |
| Runtime risk | Medium | Too much concurrency can hit provider limits; need configurable cap. |

Realistic estimate:

```txt
Phase A: scheduler metadata + deterministic tests        1-2h
Phase B: real model-slot assignment + fallback behavior  2-4h
Phase C: timeout/cancel cleanup                          2-4h
Phase D: artifact/UI visibility                          1-2h
```

Recommended first slice: Phase A+B only. Do not touch timeout cancellation until the scheduler behavior is proven.

## 4. Acceptance criteria

- Import `route-dashboard` from Svelte Control Room registers project and shows it in header project switcher.
- User can activate imported project without new session/manual guessing.
- Graphify tab lists imported project after import.
- Build Graphify clearly says whether it only builds or also imports/registers.
- Runtime panel clearly labels global vs project-scoped data.
- Audit ledger writes project-scoped runtime files; global ledger remains generated compat aggregate. UI copy still pending.
- `parallel_composer_chain(mode=file_review)` distributes target/role work across multiple configured models where possible.
- `file_review` default concurrency scales dynamically from target count, model slots, and provider cap; explicit `concurrencyWindow` still overrides.
- `file_review` output exposes scheduler metadata plus `actualModel`, `modelSlot`, `attemptedModels`, and `fallbackUsed` per role/task.
- No changes to legacy `architecture/src/dashboard/*` for this gap.

## 5. Unified Composer → Executor Gate Plan

Status: NEW / PM-DIRECTED 2026-07-03

Problem:

```txt
executor role     = misnamed planner LLM
planner role      = creates execution plan/checklist
executor_pool     = physical file/command execution
parallel composer = analysis/judge lane
```

This naming creates friction. PM expectation: one gate should orchestrate the whole flow when approved.

### Target mental model — PM DECISION

```txt
parallel_composer_chain = one PM-facing orchestration gate

mode=file_review | batch_audit | team_review | execution
judge=true
executor=true
commands=["npm run typecheck"]
allowedFiles=[...]
```

No separate PM-facing executor step for the normal workflow.

Internal flow when `executor=true`:

```txt
1. planner/reviewer/audit roles analyze
2. planner creates concrete executor task/checklist
3. judge checks conflicts / risk
4. executor_pool runs physical execution internally
5. Worker Judge checks diff/boundary/command result
6. final aggregate returns one answer to PM
```

`executor=true` is the one switch. It means:

```txt
make execution task -> run executor_pool -> judge result
```

Do not split this into separate user-visible calls unless PM explicitly asks for low-level executor_pool.

### Rename/role cleanup proposal

Current confusing name:

```txt
composer role: executor
```

PM decision:

```txt
- Canonical planning role is `planner`.
- `planner` creates execution plan/checklist; it does not touch files.
- Keep old `executor` role as backward-compatible alias for planner-style execution planning.
- Do not introduce `handoff` as a canonical role name.
- `executor_pool` remains the physical engine.
```

Reason:

```txt
planner = common/generic role name for making docs/plans/checklists
executor_pool = clear name for actual bounded execution
```

### `executor_pool` responsibility after unification

`executor_pool` becomes the internal physical lane called by `parallel_composer_chain` when `executor=true`.

Normal PM workflow:

```txt
parallel_composer_chain(..., executor=true)
```

Not:

```txt
parallel_composer_chain(...)
then manually call executor_pool(...)
```

Direct `executor_pool` MCP remains available as the replacement for old delegate-task: a bounded parallel worker execution path, not a single delegated task.

Default behavior:

```txt
parallel_composer_chain(..., executor=true)
  -> planner enabled internally
  -> executor_pool runs internally

executor_pool(...)
  -> planner=false
  -> caller already owns task/scope/allowedFiles
  -> executor_pool just executes bounded task
```

So direct `executor_pool` does not run planner by default. It assumes PM/agent already prepared the task.

Execution behavior is inferred from supplied inputs:

```txt
commands only          -> validation only, no file edits
patches present        -> apply exact deterministic patches
externalWorkers=true   -> spawn bounded workers, capture diff
```

No extra public `executorMode` required unless ambiguity appears later.

### Worker count policy

Planner can recommend worker count, but gate clamps it:

```txt
small scope: 1-2 workers
file_review multi-file: 2-4 workers
batch_audit large project: 4-8 workers max
```

Worker Judge checks collision after merge:

```txt
import overlap
shared state mutation
circular dependency
file boundary collision
command failure
```

### Judge timing

```txt
file_review  -> per-file judge -> aggregate judge -> executor_pool -> Worker Judge
batch_audit  -> per-batch judge -> consolidation judge -> executor_pool -> Worker Judge
team_review  -> role conflict judge -> optional executor_pool -> Worker Judge
execution    -> planner judge -> executor_pool -> Worker Judge
```

### Acceptance criteria

- PM can run one MCP call for review + judge + executor validation. Code path added; live MCP smoke passed after restart.
- `executor=true` on `parallel_composer_chain` calls `executor_pool` internally for `file_review` and `batch_audit`.
- `commands=["npm run typecheck"]` works from executor safe allowlist after MCP restart.
- `executor` role is deprecated in docs in favor of `planner`, but old alias remains.
- Final response includes composer verdict, executor result, Worker Judge result, and commands when executor path runs.
- Validation-only executor runs can return `executed` with zero patches when safe commands pass.

## 6. Review questions for PM

1. Should `projects/<slug>/runtime/*` become canonical, with `Hermes/` phased out after backup? Answered partial: audit ledger yes; broader artifacts/evidence pending.
2. Should a global audit aggregate remain generated from project ledgers? Answered: yes, compat aggregate.
3. Should import auto-build Graphify by default, or require explicit second click? Answered: explicit build/import controls, no hidden auto-build.
4. Should build unknown project auto-register via `/api/projects/import-graphify`? Answered: build endpoint can import when requested or when no registered root exists.
5. Should `/api/project` be deprecated in favor of `/api/projects` for Svelte? Answered: active Svelte header now uses `/api/projects`.
6. What max concurrency is safe for `file_review` model-slot scheduling: 4, 6, or 8 work items? Answered: dynamic cap min(targets, modelSlots, providerCap, 50); live smoke used 6.

## 6. Non-goals for first pass

- No DB schema migration unless required.
- No legacy dashboard patch.
- No Graphify parser changes.
- No autonomous runtime execution changes.
- No deleting existing `Hermes/` or legacy audit backups until PM confirms backup. `audit/ledger.jsonl` remains compat aggregate.
