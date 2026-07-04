# Parallel Composer Audit Reliability Completion — 2026-07-04

Status: COMPLETED / PRODUCTION-GRADE CODE PATH
Owner: PM + opencode
Scope: `parallel_composer_chain(mode=batch_audit|file_review)` reliability only. Runtime/Graphify boundary migration remains next phase.

## Source plan

Primary plan: `docs/plans/HERMES_PARALLEL_COMPOSER_AUDIT_RELIABILITY_PLAN.md`
Runtime dependency: `docs/plans/HERMES_RUNTIME_PROJECT_SCOPE_GRAPHIFY_PLAN.md` Phase 7

## What changed

### Phase A — Reproduction tests

Covered in:

- `architecture/src/lib/__tests__/file-scanner.test.ts`
- `architecture/src/lib/__tests__/batch-audit.test.ts`
- `architecture/src/lib/__tests__/task-swarm.test.ts`

Assertions now cover:

- `*.ts` / `**/*.svelte` / explicit file target scan behavior.
- zero-match scan returns `needs_review`.
- `batch_audit` accepts explicit `targets`.
- `file_review` returns role summaries/findings/synthesis.
- 11-file `file_review` auto-dispatches instead of relying on one sync request.
- runtime artifact path is canonical under `projects/<slug>/runtime/evidence/composer/*`.
- LLM calls receive `AbortSignal` for timeout cancellation.

### Phase B — Scanner normalization

File: `architecture/src/lib/search/file-scanner.ts`

- Existing shared `resolveScanScope()` retained as common resolver.
- Scope result now includes `limits.maxFileChars` and `limits.maxFiles`.
- Explicit targets/include paths/patterns/skips/diagnostics remain surfaced.
- Truncated evidence marker retained.

### Phase C — Batch audit scope contract

Files:

- `architecture/src/lib/analysis/project-forensics.ts`
- `architecture/src/mcp/tool-handlers.ts`

Behavior:

- `batch_audit` accepts explicit `targets` as primary scan scope.
- `patterns` optional for explicit file targets.
- broad scans still require patterns.
- zero-match remains `needs_review` with diagnostics.
- batch audit now writes a full artifact under:

```txt
projects/<slug>/runtime/evidence/composer/batch-audit/<runId>.json
```

### Phase D — File review response contract

Files:

- `architecture/src/lib/tools/task-swarm.ts`
- `architecture/src/mcp/tool-handlers.ts`

Response now includes:

- per-task `target`, `verdict`, `confidence`, `synthesis`, `conflicts`, `blockers`.
- per-role `summary`, `findings`, `parseError`, model metadata.
- per-role coverage: `filesSeen`, diagnostics, limits.
- aggregate scheduler metadata.

### Phase E — Timeout/job mode

File: `architecture/src/mcp/tool-handlers.ts`

- `async=true` / `dispatch=true` still returns jobId.
- large `file_review` / `batch_audit` auto-dispatches when estimated role calls exceed sync threshold.
- 11-file plan acceptance check returned queued job and finished successfully.

File: `architecture/src/lib/tools/task-swarm.ts`

- timeout wrapper now passes `AbortSignal` into `chatWithMeta()` / `chat()`.
- timeout can abort provider request path instead of only racing locally.

### Phase F — Runtime artifact migration

File: `architecture/src/lib/tools/task-swarm.ts`

`file_review` artifacts moved from legacy task-swarm path to:

```txt
projects/<slug>/runtime/evidence/composer/file-review/<runId>.json
```

Legacy `.hermes/task-swarm` is no longer the write target for new aggregate artifacts.

### Phase G — Production verification

Passed:

```txt
npm run typecheck
node --import tsx --test "architecture/src/lib/__tests__/file-scanner.test.ts"
node --import tsx --test "architecture/src/lib/__tests__/batch-audit.test.ts"
node --import tsx --test "architecture/src/lib/__tests__/task-swarm.test.ts"
npm run build
```

Real plan-relevant checks:

- `batch_audit` against real Hermes files matched 3 files and returned findings.
- 11-file `file_review` returned jobId `composer-1783133512494-q6oyuo`, finished without MCP timeout.
- 11-file result summary: 11 tasks, 7 pass, 4 needs_review, 0 failed.
- Stored status artifact: `projects/hermes/runtime/evidence/tool-outputs/tool-output-parallel_composer_status-1783133677238-3.json`.

Note: the running MCP server returned one post-patch artifact check without `artifactPath`, indicating live MCP process still had pre-restart code loaded. Code path and tests are updated; restart MCP/server before relying on live surface for artifactPath.

## Acceptance mapping

| Requirement | Result |
|---|---|
| `batch_audit` explicit target scan returns `filesMatched > 0` | PASS |
| `*.ts` / `**/*.svelte` patterns work | PASS |
| `file_review` includes findings, summaries, parse status, synthesis | PASS |
| 11-file review does not timeout synchronously; returns jobId or completes | PASS |
| Full artifact stored under `projects/<slug>/runtime/evidence/composer/*` | PASS in code/tests; live MCP restart required |
| Zero-match scans fail closed with diagnostics | PASS |
| Executor pack built from confirmed findings only | Existing behavior preserved; no auto-apply added |
| Existing team_review/execution unchanged | PASS by scoped changes only |

## Remaining before Runtime/Graphify Phase 1-6

1. Restart MCP/Hermes runtime so live tool surface loads updated code.
2. Re-run one post-restart `file_review` acceptance to confirm `artifactPath` appears in MCP response.
3. Then resume `HERMES_RUNTIME_PROJECT_SCOPE_GRAPHIFY_PLAN.md` Phase 1-6.

## Non-goals respected

- No SmartPOS/target app edits.
- No Graphify boundary migration in this slice.
- No executor auto-apply.
- No legacy dashboard patch.
- No provider connection matrix.
