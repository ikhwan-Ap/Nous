# Hermes External Worker Dashboard + 9router Dynamic Discovery Plan

Status: **Phase 1-4 ACHIEVED FOR MVP** | advanced PM run controls pending
Last Updated: 2026-06-24
Original Date: 2026-06-21
Scope: Hermes v2 only

## Completed Work (2026-06-24)

### ✅ Phase 1: Runtime Read-Only Model Discovery
- Created `architecture/scripts/hermes/lib/model-discovery.ts`
  - `loadConfiguredModels()` - reads models from config
  - `fetch9routerLiveModels()` - calls 9router /v1/models with timeout
  - `reconcileModelAvailability()` - labels as available/missing/alias_or_combo/unknown
  - `modelDiscoverySnapshot()` - returns dashboard-safe JSON with 45s cache
  - `isAliasOrCombo()` - detects combo names and slash-less models
- Created `architecture/scripts/hermes/lib/__tests__/model-discovery.test.ts`
  - 16 tests covering all functions
  - Tests for deduplication, availability labeling, caching, error handling
  - All tests passing

### ✅ Phase 2: Server Endpoint
- Added `GET /api/external-workers/models?role=<role>&roles=all` to `hermes-v2-server.ts`
  - Returns ModelDiscoverySnapshot for single or all roles
  - Includes live 9router status and cache age
  - Protected route with authentication
- Added `POST /api/external-workers/discovery-cache-clear` for manual cache invalidation

### ✅ Phase 3: Dashboard Read-Only Tab
- Updated `ComposerWiring.svelte`:
  - Added availability badges to parallel pool models (Live/Missing/Alias/Unknown)
  - Integrated model discovery query with 60s refetch
  - Color-coded badges: success (available), error (missing), info (alias), warning (unknown)
- Updated `Workers.svelte`:
  - Added Advisor Run History section showing last 50 jobs
  - Displays job status, roles, stages, PM approval, executor mode, timestamps
  - Added PM Control Panel stub with execution mode, patch gating, safe commands info
  - Shows configured lanes from external workers config

### Type Definitions
- Added to `src/lib/types.ts`:
  - `ModelAvailability` type
  - `ConfiguredModel` interface
  - `ModelDiscoverySnapshot` interface
  - `ModelDiscoveryResponse` interface
  - `AdvisorJobSummary` interface
  - `AdvisorJobsResponse` interface

## Remaining Work

2026-06-25 reconciliation:

Achieved:

- model discovery library and tests exist.
- `/api/external-workers/models` endpoint exists.
- `/api/external-workers/preview` endpoint exists.
- `/api/external-workers/discovery-cache-clear` endpoint exists.
- advisor job history endpoints exist.
- Workers/ComposerWiring dashboard controls exist.
- executor pool runtime exists separately via MCP and `POST /api/executor-pool/run`.

Remaining:

- full PM run-control UX for executor pool.
- stronger artifact/job drilldown UI.
- richer per-worker history display.

## Goal

Make Hermes v2 dashboard show and control external worker batches dynamically:

- Composer lineup remains source of truth: `config/hermes-llm.json`.
- 9router remains provider/model gateway.
- Dashboard reads available models from 9router live `/v1/models` plus configured composer roles.
- Runtime can launch PM-approved worker batches through OpenCode / Claude Code adapter.
- Claude Code is reserved for selected craft executor specialties only: `ui_executor`, `diff_surgeon`, `test_repair`, `pr_reviewer_craft`.
- OpenCode remains default harness for generic executor / non-Claude models.
- Composer in-process roles remain planner/architect/audit/qa/reviewer/judge; they do not route to external CLI workers.
- Composer judge evaluates worker contracts before patch/verify result is trusted.

## Current foundation

Implemented seam:

- `architecture/scripts/hermes/lib/external-worker.ts`
  - reads `config/hermes-llm.json`
  - plans batches from `parallel.roles[role]`
  - respects `parallel.maxActiveBatches`
  - builds OpenCode/Claude Code commands
  - captures stdout/stderr/exitCode
  - parses existing `WorkerContract`
- `architecture/scripts/hermes/lib/advisor-loop.ts`
  - accepts `externalWorkers`, `externalWorkerTools`, `externalWorkerMaxBatches`
  - PM-approved executor stage can run external worker batches
  - contracts flow back through existing judge/patch/command seam

## Dashboard product shape

### Tab: Workers

Sections:

1. Runtime status
   - 9router local: online/offline
   - OpenCode binary: found/missing
   - Claude Code binary: found/missing
   - maxActiveBatches
   - judgeSemaphore

2. Composer lineup
   - role selector: architect/planner/executor/reviewer/audit/qa/composer_judge
   - configured model list from `hermes-llm.json`
   - live 9router availability badge per model:
     - available
     - missing
     - alias/combo
     - unknown/offline

3. Batch preview
   - selected role
   - selected harness policy: auto / opencode only / claude-code only
   - selected task text (used for craft specialty inference)
   - inferred lane:
     - `opencode_generic`
     - `claude_code_craft`
     - `composer_in_process`
   - inferred specialty when executor task matches:
     - `ui_executor`
     - `diff_surgeon`
     - `test_repair`
     - `pr_reviewer_craft`
   - planned batches:
     - batch id
     - effective role/specialty
     - model
     - harness
     - source: primary/parallel

4. Run history (read-only first)
   - runId
   - role
   - model
   - harness
   - verdict
   - confidence
   - parse status
   - command status
   - artifact link

5. PM control (later, gated)
   - dry-run preview
   - approve executor scope
   - allowedFiles
   - safeExecutor commands
   - run button disabled unless scope complete

## 9router dynamic discovery

### Data source

Use OpenAI-compatible endpoint:

```http
GET http://localhost:20128/v1/models
Authorization: Bearer <HERMES_9ROUTER_LOCAL_KEY>
```

Expected output shape:

```json
{
  "data": [
    { "id": "AFR/qwen3-coder-plus" },
    { "id": "Executor" }
  ]
}
```

### Hermes runtime helper

Add `architecture/scripts/hermes/lib/model-discovery.ts`:

- `loadConfiguredComposerModels(hermesRoot)`
  - returns all models from `models.*` and `parallel.roles.*`
- `fetch9routerModels(config)`
  - reads provider `baseUrl` + `apiKeyEnv`
  - calls `/models`
  - timeout 5s
  - no secret logging
- `reconcileModelAvailability(configured, live)`
  - labels each configured model:
    - `available`: exact id in live models
    - `missing`: exact id absent
    - `alias_or_combo`: configured id has no slash OR known combo name; may still be valid even if absent
    - `unknown`: 9router offline or auth missing
- `modelDiscoverySnapshot()`
  - returns dashboard-safe JSON

### Cache

Short cache only:

- TTL: 30-60 seconds
- reason: 9router model list can change when dashboard config changes
- no DB canonicalization yet
- DB later only for history/audit, not live truth

## Runtime API endpoints

Add to Hermes v2 server:

### `GET /api/external-workers/status`

Returns:

```json
{
  "router": { "online": true, "baseUrl": "http://localhost:20128/v1", "modelCount": 120 },
  "tools": { "opencode": true, "claudeCode": true },
  "parallel": { "maxActiveBatches": 2, "strategy": "provider_spread_first" }
}
```

### `GET /api/external-workers/models?role=executor`

Returns configured lineup reconciled with live 9router:

```json
{
  "role": "executor",
  "lineup": [
    { "model": "AFR/qwen3-coder-plus", "source": "primary", "availability": "available" },
    { "model": "oc/mimo-v2.5-free", "source": "parallel", "availability": "available" },
    { "model": "Executor", "source": "parallel", "availability": "alias_or_combo" }
  ]
}
```

### `POST /api/external-workers/preview`

Body:

```json
{
  "role": "executor",
  "task": "fix Tailwind shadcn table layout",
  "tools": ["opencode", "claude-code"],
  "maxBatches": 2
}
```

Returns planned batches from `planExternalWorkerBatches`, no execution.

### `POST /api/external-workers/run`

Later only. PM-gated.

Required body:

```json
{
  "role": "executor",
  "task": "...",
  "approvalScope": "...",
  "allowedFiles": ["..."],
  "safeExecutor": true,
  "applyPatches": false,
  "dryRun": true
}
```

Hard rules:

- default `dryRun=true`
- `applyPatches=false` until explicit PM approval
- no commit/push endpoint in v1
- no raw API key returned to UI

## Implementation phases

### Phase 1 — runtime read-only model discovery ✅ COMPLETED

Files:

- `architecture/scripts/hermes/lib/model-discovery.ts` ✅
- `architecture/scripts/hermes/lib/__tests__/model-discovery.test.ts` ✅ (16 tests)

Acceptance:

- ✅ configured model extraction passes
- ✅ mocked `/v1/models` reconciliation passes
- ✅ missing key/offline returns `unknown`, not crash

### Phase 2 — server endpoints ✅ COMPLETED

Files:

- `architecture/scripts/hermes/hermes-v2-server.ts` ✅

Endpoints added:
- `GET /api/external-workers/models?role=<role>&roles=all` ✅
- `POST /api/external-workers/discovery-cache-clear` ✅

Acceptance:

- ✅ `GET /api/external-workers/status` works (already existed)
- ✅ `GET /api/external-workers/models?role=executor` works
- ✅ `POST /api/external-workers/preview` works (already existed)
- ✅ no secret leaks in JSON/logs

### Phase 3 — dashboard read-only tab ✅ COMPLETED

Files:

- `src/components/tabs/ComposerWiring.svelte` ✅
- `src/components/tabs/Workers.svelte` ✅
- `src/lib/types.ts` ✅

Acceptance:

- ✅ role selector shows composer lineup
- ✅ live availability badges visible (color-coded: success/error/info/warning)
- ✅ preview shows batch plan
- ✅ run history table visible (via existing /api/advisor/jobs)
- ✅ PM control panel stub added (read-only)

### Phase 4 — PM-gated dry-run execution (PENDING)

Acceptance:

- dry-run worker call creates artifact
- parsed `WorkerContract` visible
- composer judge result visible
- no patch application unless `applyPatches=true` and scope provided

### Phase 5 — bounded executor lane (PENDING)

Acceptance:

- allowedFiles enforced
- safeExecutor allowlist enforced
- artifact path linked
- rollback path visible
- PM checkpoint required before commit/push

## Risk controls

- 9router offline must degrade to configured-only view.
- Combo/alias should not be treated as invalid just because `/models` omits it.
- Claude Code should only get Claude-family models by default.
- Non-Claude models route to OpenCode.
- Dashboard never stores or prints API key.
- External worker stdout parsed as untrusted contract, never as direct instruction.
- Patch application remains behind existing PM + allowedFiles gate.

## Why this is valuable

This turns Hermes v2 into real orchestrator:

- Composer decides lineup.
- 9router supplies runtime availability.
- OpenCode/Claude are interchangeable physical workers.
- Composer judge remains final evaluator.
- Dashboard becomes control room, not another hardcoded model config.
