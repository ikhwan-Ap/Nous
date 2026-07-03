# Hermes Runtime Project Scope + Graphify/Svelte Gap Plan

Status: IMPLEMENTED / FOLLOWUP_UI_DONE / DESIGN_GAP_REOPENED
Owner: PM + opencode
Date: 2026-07-03
Mode: core runtime scoping exists, but multi-project boundary is reopened: target apps must be read-only; all evidence/runtime must stay inside Hermes.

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
| Project switcher | Header project list now loads canonical `/api/projects`. | `src/App.svelte`, `ControlRoom.svelte` |
| Graphify build | Svelte Graphify build calls `/api/projects/build-graphify` with optional path override + register-after-build. | `Graphify.svelte`, `ControlRoom.svelte` |
| Build + register | Backend supports `/api/projects/import-graphify`; build endpoint can also import when requested/root missing. | `architecture/src/routes/project-intel-routes.ts` |
| Runtime artifacts | Code-path tool outputs, composer cases, and md-index now write under `projects/<slug>/runtime/*`; legacy `Hermes/` remains compat/transitional. | `context-budget.ts`, `artifact-registry.ts`, `md-index.ts` |
| Audit ledger | New writes are project-scoped under `projects/<slug>/runtime/audit/ledger.jsonl`; `audit/ledger.jsonl` is regenerated as compat aggregate. Legacy backfill CLI added. | `control-room.ts`, `runtime:audit:migrate` |

## 2. Gap status

### G1 — Project list source mismatch — CLOSED 2026-07-03

Svelte header now uses the canonical project list endpoint:

```txt
GET /api/projects
```

Evidence: `src/App.svelte` maps `/api/projects` response to `ProjectSwitcher` items.

### G2 — Import does not automatically build Graphify — CLOSED BY PRODUCT DECISION 2026-07-03

Decision: no hidden auto-build. Import/register and Graphify build stay explicit user actions.

### G3 — Build Graphify does not guarantee project registration — CLOSED 2026-07-03

`/api/projects/build-graphify` now supports explicit `importProject=true`; it also imports/registers when the slug has no registered root. Dedicated `/api/projects/import-graphify` remains available for build+import in one call.

Evidence: `architecture/src/routes/project-intel-routes.ts`.

### G4 — Runtime/global vs project state boundary is unclear — CLOSED 2026-07-03

Storage boundary and UI labels now separate:

- project-scoped canonical runtime: `projects/<slug>/runtime/*`
- generated compatibility aggregate: `audit/ledger.jsonl`
- legacy/transitional area: `Hermes/*`

Evidence: `ControlRoom.svelte`, `Storage.svelte`.

### G5 — Ledger is global file, not project-owned file — CLOSED 2026-07-03

Canonical ledger is now per project:

```txt
projects/<slug>/runtime/audit/ledger.jsonl
```

Global file remains generated compatibility aggregate:

```txt
audit/ledger.jsonl
```

Backfill CLI:

```txt
npm run runtime:audit:migrate
```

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
provider call cancellation on timeout        # yes: chat() options support AbortSignal; retry/backoff delay abortable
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

Implementation note: large file review now distributes work across configured model slots where possible and exposes scheduler metadata for verification.

## 3. Implemented direction + remaining followups

### D1 — Make `projects/<slug>/runtime/*` the canonical runtime home — CORE DONE 2026-07-03

Decision: runtime output should live with the project so the owner can answer "hasil runtime project ini di mana?" without chasing global folders.

Implemented:

```txt
projects/<slug>/runtime/audit/ledger.jsonl                         # canonical per-project audit ledger
audit/ledger.jsonl                                                 # regenerated compat aggregate
npm run runtime:audit:migrate                                      # backfill legacy global ledger
projects/<slug>/runtime/evidence/tool-outputs/                     # tool output artifacts from code path
projects/<slug>/runtime/evidence/composer/.registry/<caseId>/      # composer case artifacts/evidence
projects/_global/runtime/evidence/composer/.registry/cases.json    # global case index only
projects/<slug>/runtime/registry/md-index.<slug>.json              # markdown index output
```

Still not done:

```txt
PM-approved deletion/phasing of legacy generated `Hermes/`
live-browser import smoke
```

Backup completed before cleanup decision:

```txt
.hermes/backups/runtime-legacy-20260703-162512
files: 2434
bytes: 104503239
scope: Hermes/, audit/, projects/
```

`Hermes/` remains transitional/internal until PM confirms backup and deletion policy.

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

### D3 — Make import/build lifecycle explicit in UI — DONE 2026-07-03

Explicit lifecycle kept; no hidden auto-build:

```txt
1. Detect path
2. Import/register project
3. Build Graphify
4. Activate project
```

For new path + Graphify action, backend supports combined endpoint:

```txt
POST /api/projects/import-graphify
```

For existing registered project, Svelte Graphify calls:

```txt
POST /api/projects/build-graphify
```

Build modal supports project path override and `importProject=true` for register-after-build.

### D4 — Active project switch after import — DONE 2026-07-03

Done:

- Import card sets `activeProject` to imported slug after `/api/projects/import-path` success.
- Import card emits `hermes:projects-changed` so header project list refreshes.
- Control Room reloads after import with the new slug.
- Graphify project cards still support manual activate.

No page reload needed for import path.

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

Implemented slices:

| Layer | Status | Notes |
|---|---|---|
| Internal scheduler | DONE | Dynamic concurrency + round-robin model slots. |
| LLM client timeout | DONE | `chat()` accepts options; retry/backoff delay is abortable. |
| MCP surface | DONE | Public MCP routes through `parallel_composer_chain(mode=file_review)`. |
| Artifacts | DONE | Role result exposes `modelSlot`, `actualModel`, `attemptedModels`, `fallbackUsed`. |
| Tests | DONE | Deterministic scheduler/model-slot coverage added. |
| Runtime risk | DONE | Concurrency bounded by targets, model slots, provider cap, explicit override. |

## 4. Acceptance criteria

| Criteria | Status |
|---|---|
| Import `route-dashboard` from Svelte Control Room registers project and shows it in header project switcher. | DONE — shared `/api/projects` list + import event refresh. |
| User can activate imported project without new session/manual guessing. | DONE — import card auto-activates; Graphify cards support manual activate. |
| Graphify tab lists imported project after import. | DONE for canonical `/api/projects` list + refresh after Graphify build/import. |
| Build Graphify clearly says whether it only builds or also imports/registers. | DONE — build modal has explicit register-after-build checkbox; backend returns `imported`. |
| Runtime panel clearly labels global vs project-scoped data. | DONE — Control Room boundary card + Storage canonical/compat labels. |
| Audit ledger writes project-scoped runtime files; global ledger remains generated compat aggregate. | DONE. |
| Composer/tool/md-index artifacts write to project runtime paths from code path. | DONE. |
| `parallel_composer_chain(mode=file_review)` distributes target/role work across multiple configured models where possible. | DONE. |
| `file_review` default concurrency scales dynamically from target count, model slots, and provider cap; explicit `concurrencyWindow` still overrides. | DONE. |
| `file_review` output exposes scheduler metadata plus `actualModel`, `modelSlot`, `attemptedModels`, and `fallbackUsed` per role/task. | DONE. |
| No changes to legacy `architecture/src/dashboard/*` for this gap. | DONE. |

## 5. Unified Composer → Executor Gate Plan

Status: IMPLEMENTED / LIVE_SMOKE_DONE / COMMITTED 2026-07-03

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

1. Should `projects/<slug>/runtime/*` become canonical, with `Hermes/` phased out after backup? Answered: yes for audit/composer/tool-output/md-index code paths; deletion blocked until backup.
2. Should a global audit aggregate remain generated from project ledgers? Answered: yes, compat aggregate.
3. Should import auto-build Graphify by default, or require explicit second click? Answered: explicit build/import controls, no hidden auto-build.
4. Should build unknown project auto-register via `/api/projects/import-graphify`? Answered: build endpoint can import when requested or when no registered root exists.
5. Should `/api/project` be deprecated in favor of `/api/projects` for Svelte? Answered: active Svelte header now uses `/api/projects`.
6. What max concurrency is safe for `file_review` model-slot scheduling: 4, 6, or 8 work items? Answered: dynamic cap min(targets, modelSlots, providerCap, 50); live smoke used 6.

## 7. Reopened gap — Hermes must be the only runtime/evidence owner

### Problem statement

PM expectation:

```txt
Hermes = central multi-project aggregator
Target app = external read-only source tree
```

Therefore importing a project must only register and index the external root. Hermes must not require evidence files inside that app, and must not write runtime artifacts into that app.

Current implementation violates that boundary in Graphify and project root inference:

| Gap | Current behavior | Required behavior |
|---|---|---|
| Graphify output | Writes/reads `<projectRoot>/.graphify` as preferred output. | Write/read `projects/<slug>/runtime/graphify/*` in Hermes. |
| Graphify ignore | Can auto-write `<projectRoot>/.graphifyignore`. | Keep ignore/profile rules in Hermes config/runtime only. Target app stays untouched. |
| Extra ignore | `extraIgnore` mutates target `.graphifyignore`. | Pass/derive ignore from Hermes-side temp profile or scanner config. |
| Import path | Absolute path must be inside `HERMES_PROJECTS_ROOT`. | Absolute paths can point anywhere readable, with explicit safe read-only boundary. |
| Stack lookup | DB project list can infer root from `join(hermesRoot, '..', slug)`. | Stack/path must come from registered root metadata. No sibling-path guessing. |
| Profile persistence | Import writes live registry into `config/project-profiles.json`. | Runtime registry should live in Hermes runtime/DB; `config/` is seed/default only. |
| Composer audit reliability | `batch_audit` matched zero files for existing targets; multi-file `file_review` timed out; single-file `file_review` returned pass metadata without detailed findings. | Parallel composer must produce deterministic per-file/folder evidence before it is trusted as final audit gate. |

### Canonical boundary

```txt
external app root
  source files only
  read-only from Hermes
  no .graphify writes
  no .graphifyignore writes
  no Hermes evidence/runtime files

Hermes repo
  projects/<slug>/runtime/profile.json
  projects/<slug>/runtime/audit/ledger.jsonl
  projects/<slug>/runtime/evidence/*
  projects/<slug>/runtime/graphify/graph.json
  projects/<slug>/runtime/graphify/GRAPH_TREE.html
  projects/<slug>/runtime/registry/*
  projects/<slug>/runtime/scanners/*
```

### Implementation plan

#### Phase 1 — Hard boundary guard

- Add one central helper:

```txt
resolveRegisteredProjectRoot(slug) -> external app root
projectRuntimeDir(slug) -> Hermes runtime root
```

- All code must choose explicitly between:

```txt
read source: external root
write runtime: Hermes runtime dir
```

- Add guard tests: no Graphify/audit/evidence function may write under external root.

#### Phase 2 — Move Graphify runtime into Hermes

- Change Graphify output target from:

```txt
<projectRoot>/.graphify
```

  to:

```txt
projects/<slug>/runtime/graphify
```

- Preserve legacy reader fallback only:

```txt
1. projects/<slug>/runtime/graphify
2. old <projectRoot>/.graphify       # read-only migration fallback
3. old projects/<slug>/.graphify     # read-only migration fallback
4. old projects/<slug>/graphify-out  # read-only migration fallback
```

- New writes must only hit Hermes runtime.

#### Phase 3 — Remove target `.graphifyignore` mutation

- Disable `autoWriteGraphifyIgnore()` for target app paths.
- Replace with Hermes-side generated ignore profile:

```txt
projects/<slug>/runtime/graphify/ignore.generated
```

- If Graphify CLI cannot consume external ignore file directly, use a Hermes temp scan workspace/cache, not target app mutation.

#### Phase 4 — Import path should be global read-only

- Allow absolute import paths outside `HERMES_PROJECTS_ROOT`.
- Keep browser default at `HERMES_PROJECTS_ROOT`, but manual absolute path may point elsewhere.
- Validate:

```txt
exists
is directory
readable
not Hermes restricted path unless explicit _hermes
not network/system blocked path unless PM approves
```

#### Phase 5 — Store registered root as source of truth

- Runtime profile canonical:

```json
{
  "slug": "festivia",
  "name": "festivia",
  "root": "D:/App/laragon/www/festivia",
  "rootMode": "external-readonly",
  "stack": "laravel",
  "languages": ["php", "javascript"],
  "frameworks": ["laravel", "laravel-modules"],
  "markers": ["composer.json", "artisan", "routes/web.php"]
}
```

- DB may mirror it, but stack detection/listing must not guess sibling root.
- `config/project-profiles.json` becomes default/seed overlay, not live import registry.

#### Phase 6 — Scanner + UI alignment

- UI labels:

```txt
Source root: external app path
Hermes runtime: projects/<slug>/runtime/*
```

- Project dropdown/selectability based on registered source root existing.
- Import success should show:

```txt
registered root
detected stack
runtime path
next action: build graphify / scan / audit
```

#### Phase 7 — Parallel composer audit repair

Dedicated production plan: `docs/plans/HERMES_PARALLEL_COMPOSER_AUDIT_RELIABILITY_PLAN.md`.

Observed during this review:

```txt
parallel_composer_chain(mode=batch_audit) with explicit targets -> filesMatched=0
parallel_composer_chain(mode=file_review) with 11 explicit files -> MCP timeout at 120s
parallel_composer_chain(mode=file_review) with 1 file -> completes, but returns pass/metadata only, no useful per-file findings
parallel_composer_chain(mode=team_review) -> completes, but summaries are partial/truncated and not enough as source of truth
```

Conclusion: parallel composer is useful as second opinion, but not yet reliable as the primary per-file/folder audit gate for this migration. Until fixed, deterministic repo tools (`repo_read_file`, `repo_search`, `repo_diff_*`, local grep/read) remain source of truth.

Fix requirements:

- `batch_audit` must correctly resolve explicit file targets and folder targets.
- `file_review` must return detailed per-file findings, not only pass/fail metadata.
- Multi-file `file_review` must chunk/schedule without MCP request timeout.
- Output must include:

```txt
target file
matched lines/functions
finding summary
severity
confidence
evidence excerpt
recommended fix
false-positive notes
```

- Composer aggregate must expose all per-file findings in the MCP response, not only stored artifact pointers.
- Acceptance: given the current target list, review returns findings for at least:

```txt
architecture/src/lib/integrations/graphify.ts
architecture/src/lib/reporting/control-room.ts
architecture/src/routes/project-intel-routes.ts
architecture/src/server.ts
src/components/control-room/ImportProjectCard.svelte
```

- Until acceptance passes, use composer only after deterministic evidence collection, not before.

### Acceptance criteria

- Importing `D:/App/laragon/www/festivia` creates/updates only Hermes-owned registry/runtime files.
- No file is created/modified inside `D:/App/laragon/www/festivia` by import, scan, or Graphify build.
- Graphify status reads from `projects/festivia/runtime/graphify/*`.
- Audit/event/evidence paths all live under `projects/festivia/runtime/*`.
- Project list shows external source root and Hermes runtime path separately.
- Stack detection uses registered root, not `join(hermesRoot, '..', slug)` guessing.
- Parallel composer `batch_audit` and `file_review` correctly scan explicit targets and return detailed per-file findings without timeout.

### Non-goals for this fix

- No auto-modifying target apps.
- No hidden Graphify build after import.
- No deleting legacy Graphify outputs until PM approves migration cleanup.
- No changing target app repos unless PM explicitly requests app-side edits.

## 8. Non-goals for first pass

- No DB schema migration unless required.
- No legacy dashboard patch.
- No Graphify parser changes unless needed for Hermes-side output routing.
- No autonomous runtime execution changes.
- No deleting existing `Hermes/` or legacy audit backups until PM confirms backup. `audit/ledger.jsonl` remains compat aggregate.
