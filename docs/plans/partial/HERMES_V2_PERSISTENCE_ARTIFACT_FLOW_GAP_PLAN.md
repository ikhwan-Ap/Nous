# Hermes v2 Persistence, Artifact, and Executor Pool Flow Gap Plan

Status: core persistence achieved; all 4 partial items resolved; Batch A–D done; Phase 7 promotion/release deferred
Created: 2026-06-25
Owner: PM
Scope: Hermes v2 runtime, PostgreSQL persistence, advisor/executor jobs, artifact lifecycle, executor_pool integration

## Executive Summary

Hermes v2 already has a strong PostgreSQL-backed memory and audit foundation:

- project registry
- workspace sessions
- assistant memory
- feedback loop
- signal audit trail
- LLM metrics
- alerts/control-room data

The core runtime persistence gap is now closed for MVP: advisor jobs/stages, executor jobs, artifact registry/events, and retention cleanup are persisted/queryable in PostgreSQL. The remaining work is non-critical polish and Phase 7 promotion/release integration.

Current closure map:

| Area | Status | Notes |
|---|---|---|
| Phase 1 build artifact policy | achieved | `dist/`, `.vite/`, `tmp/` ignored/untracked policy in place |
| Phase 2 advisor job persistence | achieved | `advisor_jobs`, queued/running/finished/failed, DB-first API |
| Phase 3 advisor stage persistence | achieved | `advisor_stages`, stage ordering/results/artifact paths |
| Phase 4 artifact registry | **FULL GLOBAL** | executor/advisor/patch backup + digest auto-generation + query API + knowledge bridge + dashboard tab |
| Phase 5 retention job | **FULL GLOBAL** | dry-run/live scripts; weekly/daily bat+ps1 scheduled; deletion requires explicit `--delete` |
| Phase 6 executor_pool persistence | achieved for direct HTTP flow | `executor_jobs`, worker judge/result/artifacts queryable |
| Phase 7 promotion/release | deferred | evidence/release promotion polish; not required for runtime audit MVP |

Non-critical remaining items:

- Phase 7: curated promotion to long-term evidence/release bundles.
- Dashboard/UI polish: richer artifact lifecycle drilldown.
- Optional metadata enhancement: `size_bytes` / `retention_until` columns — **ACHIEVED Batch A (2026-06-25)**.
- **Batch B (2026-06-25)**: Digest auto-generation in `persistExecutorJobFinished`; query API `GET /api/artifacts`, `GET /api/artifacts/:id`.
- **Batch C (2026-06-25)**: Knowledge bridge `promoteToKnowledge()` + `canPromoteToKnowledge()` read-only gate.
- **Batch D (2026-06-25)**: Dashboard projection — `Artifacts.svelte` tab wired into App.svelte, types in `$lib/types.ts`, lifecycle drilldown + promote button + event timeline modal.

The most suitable architecture for Hermes is:

```text
PostgreSQL = source of truth for metadata, lifecycle state, audit, and retrieval
Filesystem = local spool for raw artifact payloads and patch backups
GitHub Actions artifacts = short-lived build/debug artifacts
GitHub Releases / registry = promoted release artifacts
```

This fits Hermes because Hermes is governance-heavy: metadata, PM approval, trust labels, retention, and provenance matter more than keeping raw generated files in git.

## Current Hermes v2 Flow

### Chat / Answer Flow

Entry:

- `architecture/scripts/hermes/hermes-v2-server.ts`
- `runHermes()`
- `answerWithHermesV2()`
- `lib/orchestrator.ts`

Current flow:

```text
HTTP / chat request
-> resolveSession()
-> runHermes(pmApproved=false)
-> answerWithHermesV2()
-> classifyMission()
-> routeTask()
-> detectSignal()
-> recordSignalDetection()
-> compression/cache handling
-> quiet decision lookup
-> topic/scope/project context classify
-> recallMemory()
-> searchSourcesForTopic()
-> registry gated evidence search
-> reconcileHighRisk()
-> LLM iterations if needed
-> critique()
-> storeKnowledge()/storeFeedback()
-> presentAnswer()
```

Persistence already present:

- `assistant_knowledge`
- `assistant_feedback`
- `signal_audit_trail`
- `llm_metrics`
- `workspace_sessions`
- `projects`

### Advisor / Executor Flow

Entry:

- `POST /api/advisor/run`
- `runAdvisorJob()`
- `lib/advisor-loop.ts`

Current flow:

```text
POST /api/advisor/run
-> resolveSession()
-> sanitize input
-> resolve mode/roles
-> parse pmApproved, approvalScope, allowedFiles, safeExecutor, applyPatches
-> create AdvisorJobState in in-memory Map
-> enqueueAdvisorJob()
-> runAdvisorJob()
   -> buildContextPack(pmApproved?)
   -> routeTask()
   -> runAdvisorLoop()
      -> internal LLM role stages
      -> optional external worker executor stage
      -> parse WorkerContract
      -> applyWorkerPatches()
      -> runSafeExecutorCommands()
      -> writeWorkerArtifact()
-> update in-memory job status
```

Persistence currently partial:

- job state: in-memory only
- worker artifact JSON: filesystem only
- patch backup: filesystem only
- metrics: PostgreSQL `llm_metrics`
- signal/cache audit: PostgreSQL `signal_audit_trail`
- promoted composer evidence: can inject into `assistant_knowledge`

2026-06-25 update:

- direct executor pool HTTP runs persist into `executor_jobs`
- generated executor artifacts are registered in `artifact_registry`
- generated lifecycle events are recorded in `artifact_events`
- advisor queue/history remains in-memory
- artifact digest (sha256), size_bytes, retention_until, and expiration cleanup now implemented (Batch A verified 2026-06-25). Promotion/release remain Phase 7.

## Current Storage Map

### PostgreSQL

| Area | Table | Purpose |
|---|---|---|
| Projects | `projects` | Project identity and FK anchor |
| Sessions | `workspace_sessions` | Per-client/project session scope |
| Memory | `assistant_knowledge` | Reusable knowledge, evidence answers, promoted knowledge |
| Feedback | `assistant_feedback` | Challenge/reuse/reject/correction loop |
| Audit | `signal_audit_trail` | Signal/cache/compression/PM gate events |
| Metrics | `llm_metrics` | Role/model/token/latency metrics |
| Alerts | `alerts` | Control-room alert surface |

### Filesystem

| Path | Purpose | Current State |
|---|---|---|
| `Hermes/evidence/{project}/advisor-runs/{runId}/` | Raw advisor/executor worker artifacts | Ignored, no DB lifecycle |
| `.hermes/autoloop-backups/{project}/{runId}/` | Patch backups | Ignored, no DB lifecycle |
| `dist/` | Vite build output | Generated, should be untracked |
| `tmp/` | Local scratch | Ignored/no lifecycle |

### In-Memory

| Structure | Purpose | Risk |
|---|---|---|
| `advisorJobs: Map` | Advisor job status/history | Lost on restart |
| `advisorQueue` | Pending jobs | Lost on restart |
| `activeAdvisorProjectLocks` | Prevent concurrent project writes | Lost on restart |
| `n8nStatusCache` | Short cache | Acceptable |

## Main Gaps

### Gap 1: Advisor Jobs Are Not Durable

Status: still open for advisor jobs. Executor pool direct HTTP jobs have MVP persistence.

Problem:

- `advisorJobs` is a runtime `Map`.
- Job history disappears after server restart.
- Dashboard history cannot be authoritative.
- PM cannot audit executor decisions later unless raw artifact files still exist.

Impact:

- weak recovery
- weak audit trail
- cannot connect job -> artifact -> patch -> release/promotion

Recommended fix:

- Add PostgreSQL tables for advisor/executor jobs and stages.
- Keep in-memory queue for runtime speed, but persist every state transition.

### Gap 2: Worker Artifacts Lack Lifecycle State

Status: **achieved for runtime MVP** (Batch A verified 2026-06-25). Executor/advisor/patch_backup artifacts all registered with `generated` lifecycle metadata, `digest` (sha256), `size_bytes`, `retention_until`, and `artifact_events`. Promotion/expiration/cleanup logic operational. Phase 7 promotion/release polish remains open.

Problem:

- Worker artifacts are files only.
- No DB record says whether an artifact is raw, retained, promoted, released, expired, or dropped.
- No digest/source commit/approval metadata.

Impact:

- artifact buildup
- hard cleanup decisions
- hard forensic reconstruction

Recommended fix:

- Add `artifact_registry` and `artifact_events` tables.
- Every raw artifact gets DB metadata.
- Retention job can safely delete files while keeping summary metadata.

### Gap 3: Build Artifacts and Runtime Artifacts Are Mixed Conceptually

Status: documented, not fully enforced by automation.

Problem:

- `dist/` is a build artifact.
- advisor run JSON is a runtime/execution artifact.
- promoted evidence is governance artifact.
- Current docs/rules do not cleanly separate them.

Impact:

- confusion: should this be git, DB, file, release, or ignored?

Recommended fix:

- Formalize artifact classes:
  - `build`
  - `test`
  - `advisor`
  - `executor`
  - `patch_backup`
  - `evidence_summary`
  - `release_bundle`
  - `migration_bundle`

### Gap 4: Executor Pool Will Need First-Class Persistence

Status: achieved for MVP direct executor-pool runs.

Problem:

- `executor_pool` is being added as an external LLM worker lane.
- If it uses current advisor path only, its job history will inherit advisor persistence gaps.

Impact:

- worker outputs may be hard to audit
- cross-worker conflicts not durable
- PM approval scope not queryable later

Recommended fix:

- Implement persistence before or alongside `executor_pool` final integration.
- Treat `executor_pool` as a specialized advisor job type with worker batches.

### Gap 5: PM Approval / Gate Evidence Is Spread Across Layers

Status: partially achieved. Executor job row stores `pm_approved`, `approval_scope`, and `allowed_files`; separate approval ledger/source identity remains open.

Current layers:

- `hermes-v2-server.ts`: parses `pmApproved`, `approvalScope`, `allowedFiles`
- `mission-classifier.ts`: `pmApproved` changes mission classification
- `context-pack.ts`: lifts policy gates and injects PM override directive
- `advisor-loop.ts`: checks `isPmApproved()` and external worker eligibility
- `worker-contract.ts`: enforces `allowedFiles` and command allowlist

Problem:

- Approval exists as flags, not as a durable approval record.
- Later audit cannot ask: who approved what, when, with which files?

Recommended fix:

- Add `pm_approvals` table or embed approval record into `advisor_jobs`.
- Store normalized `allowed_files`, `approval_scope`, `approval_source`, `approved_at`.

## Recommended Architecture

### Core Principle

PostgreSQL stores the **truth and lifecycle**. Filesystem stores **payloads**. Git stores **source and curated docs**.

```text
Source code/docs                 -> Git
Raw generated payloads           -> Filesystem spool
Artifact metadata/lifecycle      -> PostgreSQL
Short-term CI bundles            -> GitHub Actions artifacts
Long-term release bundles        -> GitHub Releases / registry
Reusable knowledge               -> assistant_knowledge
```

### Why This Is Most Suitable

- Hermes is governance-first, so auditability matters.
- PostgreSQL is already present and used for memory/session/audit.
- Raw worker output can be large/noisy; keeping it out of DB is cleaner.
- DB metadata enables retention/promotion without loading full payloads.
- Git remains clean and source-focused.
- CI artifacts and Release assets match common open-source practice.

## Proposed Database Additions

### `advisor_jobs`

Purpose: durable job record for advisor and executor_pool runs.

Suggested columns:

```sql
CREATE TABLE advisor_jobs (
  id TEXT PRIMARY KEY,
  project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
  session_id UUID REFERENCES workspace_sessions(id) ON DELETE SET NULL,
  source TEXT NOT NULL,
  job_type TEXT NOT NULL CHECK (job_type IN ('advisor', 'executor_pool', 'composer', 'manual')),
  input TEXT NOT NULL,
  mode TEXT NOT NULL,
  roles JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL CHECK (status IN ('accepted', 'queued', 'running', 'partial', 'complete', 'error', 'cancelled')),
  pm_approved BOOLEAN NOT NULL DEFAULT false,
  approval_scope TEXT,
  allowed_files JSONB NOT NULL DEFAULT '[]'::jsonb,
  safe_executor BOOLEAN NOT NULL DEFAULT false,
  apply_patches BOOLEAN NOT NULL DEFAULT false,
  strict_worker_json BOOLEAN NOT NULL DEFAULT false,
  external_workers BOOLEAN NOT NULL DEFAULT false,
  runtime JSONB NOT NULL DEFAULT '{}'::jsonb,
  route JSONB NOT NULL DEFAULT '{}'::jsonb,
  summary TEXT,
  error TEXT,
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now(),
  started_at TIMESTAMP,
  finished_at TIMESTAMP
);
```

### `advisor_job_stages`

Purpose: durable role/worker stage outcomes.

```sql
CREATE TABLE advisor_job_stages (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  job_id TEXT REFERENCES advisor_jobs(id) ON DELETE CASCADE,
  stage_index INT NOT NULL,
  role TEXT NOT NULL,
  model TEXT,
  status TEXT NOT NULL,
  duration_ms INT,
  attempts JSONB NOT NULL DEFAULT '[]'::jsonb,
  contract JSONB,
  parse_error TEXT,
  artifact_id UUID,
  patch_results JSONB NOT NULL DEFAULT '[]'::jsonb,
  executor_results JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMP DEFAULT now()
);
```

### `artifact_registry`

Purpose: metadata + lifecycle for any generated artifact.

```sql
CREATE TABLE artifact_registry (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
  job_id TEXT REFERENCES advisor_jobs(id) ON DELETE SET NULL,
  artifact_type TEXT NOT NULL CHECK (artifact_type IN ('build', 'test', 'advisor', 'executor', 'patch_backup', 'evidence_summary', 'release_bundle', 'migration_bundle')),
  state TEXT NOT NULL CHECK (state IN ('generated', 'retained', 'promoted', 'released', 'archived', 'expired', 'dropped')),
  storage_kind TEXT NOT NULL CHECK (storage_kind IN ('filesystem', 'postgres', 'github_actions', 'github_release', 'registry', 'object_storage')),
  path TEXT,
  url TEXT,
  digest_sha256 TEXT,
  size_bytes BIGINT,
  source_commit TEXT,
  source_branch TEXT,
  generated_by TEXT,
  retention_until TIMESTAMP,
  promoted_at TIMESTAMP,
  released_at TIMESTAMP,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);
```

### `artifact_events`

Purpose: append-only lifecycle audit.

```sql
CREATE TABLE artifact_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  artifact_id UUID REFERENCES artifact_registry(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  from_state TEXT,
  to_state TEXT,
  actor TEXT,
  reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP DEFAULT now()
);
```

## Artifact Lifecycle Model

### States

```text
generated
  raw output exists, not yet reviewed

retained
  kept temporarily for debugging/handoff

promoted
  accepted as useful evidence or candidate release material

released
  attached to GitHub Release / package registry / GHCR

archived
  kept long-term outside normal retention

expired
  retention elapsed; eligible for cleanup

dropped
  payload deleted; metadata summary remains
```

### Storage Rules

| Artifact | Metadata | Payload | Retention |
|---|---|---|---|
| `dist/` build | DB/CI metadata optional | GitHub Actions artifact | 14 days |
| release `dist.zip` | DB + Release metadata | GitHub Release asset | long-term |
| advisor raw artifact | DB required | filesystem spool | 7-14 days |
| executor worker output | DB required | filesystem spool | 7-14 days |
| patch backup | DB required | filesystem spool | until job final + TTL |
| promoted evidence summary | `assistant_knowledge` + DB artifact | docs/DB | long-term |
| test report | DB/CI metadata optional | GitHub Actions artifact | 7 days |

## How This Integrates With executor_pool

Executor pool should be treated as a first-class `job_type='executor_pool'`.

Flow after executor_pool is complete:

```text
executor_pool MCP/API call
-> validate PM gate
-> insert advisor_jobs(job_type='executor_pool', status='accepted')
-> enqueue/run
-> create worker batches
-> for each worker:
   -> insert/update advisor_job_stages
   -> write raw artifact file
   -> insert artifact_registry(type='executor', state='generated')
   -> parse WorkerContract
   -> persist contract/patch_results/executor_results
-> Worker Judge aggregates stage contracts
-> persist judge result in advisor_jobs.route/summary or dedicated field
-> if clean + applyPatches -> patch apply with allowedFiles
-> backup artifacts registered as type='patch_backup'
-> final job status complete/partial/error
```

Worker Judge output should be durable:

```json
{
  "verdict": "clean|needs_pm_review|conflict|blocked",
  "conflicts": [],
  "appliedPatches": [],
  "rejectedPatches": [],
  "commands": [],
  "requiresPmReview": false
}
```

## Flow Gap Analysis

### Existing Strengths

- Memory is already trust-tiered.
- Feedback loop exists.
- Signal and compression audit exist.
- Workspace sessions provide project scoping.
- Patch application is bounded by `allowedFiles`.
- Safe command allowlist exists.
- External workers are gated by PM approval.

### Weaknesses

- Advisor jobs are volatile.
- Artifact payloads have no lifecycle metadata.
- PM approvals are flags, not durable approval records.
- `dist/` was tracked and causes build churn.
- No unified retention process.
- No first-class link: answer -> job -> stage -> artifact -> memory promotion.

### Most Important Missing Link

The critical missing link is:

```text
job_id -> stage_id -> artifact_id -> memory/evidence/release promotion
```

Without this, Hermes can run workers, but cannot fully govern them.

## Recommended Implementation Phases

### Phase 1: Clean Build Artifact Policy

Goal: stop `dist` churn.

Tasks:

- Add `dist/` and `.vite/` to `.gitignore`.
- Untrack `dist` from git.
- Keep local build behavior unchanged.

Acceptance:

- `npm run build` no longer dirties git with hashed assets.

### Phase 2: Advisor Job Persistence

Status: achieved for MVP runtime persistence on 2026-06-25.

Goal: server restart should not erase job history.

Tasks:

- Add `advisor_jobs` migration.
- Add helper module `lib/advisor-persistence.ts`.
- Insert job on `/api/advisor/run`.
- Update job on queued/running/complete/error.
- Dashboard job history reads DB first, Map as fallback.

Acceptance:

- Job history survives restart.
- Job status query can load historical jobs.

Evidence:

- Migration applied locally: `architecture/db/migrations/2026-06-25_advisor_job_persistence.sql`.
- Runtime helper exists: `architecture/scripts/hermes/lib/advisor-persistence.ts`.
- `/api/advisor/jobs` and `/api/advisor/jobs/:id` read PostgreSQL first, in-memory Map fallback.

### Phase 3: Stage Persistence

Status: achieved for MVP stage persistence on 2026-06-25.

Goal: role/worker outcomes durable.

Tasks:

- Add stage persistence migration. Implemented table name: `advisor_stages`.
- Persist every stage outcome from `runAdvisorLoop()`.
- Store parse errors, patch results, safe command results.

Acceptance:

- A completed job shows exact role/model/stage results from DB.

Evidence:

- `advisor_stages` includes `stage_index`, role/model/status/duration, parse errors, artifact path, attempts, executor results, and patch results.

### Phase 4: Artifact Registry

Status: achieved for runtime artifact registry MVP on 2026-06-25. Release/promotion polish remains Phase 7.

Goal: every generated artifact has lifecycle metadata.

Tasks:

- Add `artifact_registry` and `artifact_events` migrations.
- Add persistence helper module. Implemented: `architecture/scripts/hermes/lib/executor-persistence.ts`.
- Register executor_pool artifact outputs.
- Register advisor stage artifacts.
- Register patch backups.
- Generate digest metadata.

Acceptance:

- Artifact dashboard can list generated/retained/promoted/dropped artifacts.

Evidence:

- Migration applied locally: `architecture/db/migrations/2026-06-25_executor_artifact_persistence.sql`.
- Tables verified locally: `executor_jobs`, `artifact_registry`, `artifact_events`.
- `artifact_registry` includes `lifecycle_state`, `path`, and `digest` columns.
- Generated executor_pool artifacts are registered with lifecycle state `generated` and matching `artifact_events` rows.
- Advisor artifacts can be registered after FK fix migration: `architecture/db/migrations/2026-06-25_artifact_registry_fk_fix.sql`.
- Patch backups are registered as `artifact_type='patch_backup'` with digest and lifecycle event rows.

### Phase 5: Retention Job

Status: achieved for MVP retention on 2026-06-25. Default run marks stale artifacts expired; file deletion requires explicit `--delete`.

Goal: artifacts do not pile up.

Tasks:

- Add cleanup script `architecture/scripts/hermes/artifact-retention.ts`.
- Mark expired artifacts.
- Delete payload files after retention.
- Keep metadata row and event log.

Acceptance:

- Expired filesystem artifacts are removed safely.
- Promoted/released artifacts are not deleted.

Evidence:

- NPM scripts added: `artifact:retention:dry`, `artifact:retention`, `artifact:retention:delete`.
- Dry-run verified locally: stale artifacts `0`, orphaned patch backups `0`.
- Cleanup only targets `lifecycle_state='generated'` for configured artifact types; promoted/archived artifacts are retained.
- Payload deletion is opt-in via `--delete`; default live mode updates DB state/events only.

### Phase 6: executor_pool Persistence Integration

Status: achieved for direct executor_pool HTTP flow on 2026-06-25.

Goal: executor_pool lands on the durable flow.

Tasks:

- Make executor_pool create durable job rows. Implemented table: `executor_jobs`.
- Persist worker result and artifact list.
- Persist worker judge output.
- Register worker artifacts.
- Register patch backups.

Acceptance:

- executor_pool runs are fully auditable.
- PM can inspect who changed what and why.

Evidence:

- `POST /api/executor-pool/run` persists `queued -> running -> finished` through `persistExecutorPoolRun()`.
- `GET /api/executor-pool/jobs` lists persisted executor jobs.
- `GET /api/executor-pool/jobs/:id` returns persisted job detail plus registered artifacts.
- `worker_judge`, `allowed_files`, PM approval fields, result JSON, and artifact lifecycle events are queryable from PostgreSQL.

### Phase 7: Promotion To Evidence / Release

Status: open. This is the next non-critical phase after runtime persistence MVP.

Goal: connect artifact lifecycle to Hermes memory and release flow.

Tasks:

- Add promote action:
  - raw artifact -> evidence summary
  - evidence summary -> `assistant_knowledge(trust_label='promoted')`
  - release bundle -> GitHub Release asset
- Keep raw artifact out of docs unless curated.

Acceptance:

- Only curated summaries enter long-term memory/docs.

## Remaining Execution Roadmap

This section is the handoff checklist for finishing the non-critical tail without reopening the already-closed persistence core.

### Closed Baseline

Do not rework these unless a bug is found:

| Area | Status | Evidence |
|---|---|---|
| Advisor jobs/stages | closed | `advisor_jobs`, `advisor_stages`, DB-first `/api/advisor/jobs` |
| Executor pool jobs | closed | `executor_jobs`, `/api/executor-pool/jobs` |
| Runtime artifact registry | closed MVP | `artifact_registry`, `artifact_events`, digest/path/lifecycle |
| Retention script | closed MVP | `npm run artifact:retention:dry` verified |

### Batch A — Metadata And Retention Polish

**Status: ACHIEVED & VERIFIED 2026-06-25.**

Priority: medium. Risk: low-medium. Completed.

Goal: make artifact rows clearer for dashboard/storage inspection.

Tasks (all completed):

- ✓ Add nullable metadata columns: `size_bytes BIGINT`, `retention_until TIMESTAMPTZ`
- ✓ Add `project_slug` to `artifact_registry` for direct project filtering
- ✓ Add `job_type` polymorphic column (advisor_jobs + executor_jobs both linkable)
- ✓ Populate `size_bytes` for newly registered artifacts when file exists
- ✓ Populate `retention_until` for newly registered generated artifacts using default TTL:
  - executor/advisor raw artifacts: 14 days
  - patch backups: 7 days
- ✓ Update retention logic to prefer `retention_until` when present, fallback to `created_at + days`
- ✓ Keep file deletion opt-in with `--delete`
- ✓ Fix FK polymorphic `job_type` (advisor_jobs + executor_jobs both linkable)
- ✓ Add `job_type` + `project_slug` to `executor_jobs` for consistency

Acceptance (all verified):

- ✓ Migration applies idempotently: `2026-06-25_artifact_registry_batch_a_polish.sql` + `2026-06-25_artifact_registry_fk_fix.sql`
- ✓ New artifact rows include `size_bytes` when file exists
- ✓ `npm run artifact:retention:dry` still passes
- ✓ Promoted/archived artifacts are not selected for deletion
- ✓ Advisor artifacts registered with `job_type='advisor_jobs'`
- ✓ Patch backups registered with `artifact_type='patch_backup'`, `size_bytes`, `retention_until`
- ✓ Digest column populated with `sha256:` prefix hash
- ✓ Expired artifact detection query returns correct count
- ✓ Orphaned patch backup detection (UNION ALL executor_jobs + advisor_jobs) works

Evidence:

- Lifecycle test: `tmp/test-artifact-lifecycle.cjs` — all 5 tests pass
- Schema verified: `artifact_registry` columns include `id, project_id, project_slug, job_id, artifact_type, lifecycle_state, path, digest, metadata, created_at, updated_at, job_type, size_bytes, retention_until`

Non-goals (still deferred):

- No GitHub Release upload.
- No dashboard UI work.
- No automatic scheduled delete.

### Batch B — Artifact Query API ✅ DONE (2026-06-25)

Priority: medium. Risk: low. Can run after Batch A or independently.

Goal: make artifacts visible without direct SQL.

Endpoints (implemented):

```text
GET /api/artifacts
GET /api/artifacts/:id
```

List filters:

- `projectSlug`
- `type`
- `state`
- `jobId`
- `limit`

Detail should include:

- artifact metadata
- lifecycle events
- linked job id/type
- path/digest/size/retention fields

Acceptance (verified):

- ✓ List endpoint returns newest artifacts first.
- ✓ Detail endpoint returns event history.
- ✓ Missing artifact returns 404.
- ✓ No raw artifact payload is returned by default.
- ✓ Added to PROTECTED_PREFIXES (requires auth).
- ✓ Helper functions: `listArtifacts()`, `getArtifactDetail()` in `executor-persistence.ts`.

Non-goals:

- No dashboard UI yet.
- No payload download endpoint.

### Batch C — Phase 7 Promotion MVP

Priority: high after Batch A/B. Risk: medium. Needs PM approval for promotion semantics.

Goal: promote curated artifact evidence into Hermes memory without dumping raw worker output into docs.

Endpoint/action:

```text
POST /api/artifacts/:id/promote
```

Input:

```json
{
  "summary": "curated human-readable evidence summary",
  "trustLabel": "promoted",
  "reason": "why this artifact is worth retaining"
}
```

Tasks:

- Validate artifact exists and is not `expired`/`dropped`.
- Require curated summary text; do not promote raw JSON blindly.
- Insert/update curated summary into `assistant_knowledge` with promoted trust label.
- Update artifact lifecycle to `promoted`.
- Insert `artifact_events(event_type='promoted')` with actor/reason metadata.
- Keep filesystem payload unchanged.

Acceptance:

- Promoted artifact appears in artifact detail with `promoted` event.
- Curated summary is queryable through Hermes memory.
- Raw artifact payload is not copied into docs by default.
- Promotion is explicit and auditable.

Non-goals:

- No GitHub Release asset.
- No automatic promotion.
- No bulk promotion.

### Batch D — Dashboard Projection ✅ DONE (2026-06-25)

Priority: lower. Risk: medium. Do after Batch B.

Goal: show the already-persisted data in Control Room without changing lifecycle rules.

Tasks (all completed):

- ✓ Add Artifact Lifecycle panel/list → `src/components/tabs/Artifacts.svelte`
- ✓ Add type/state filter controls + KPI row (total/generated/promoted/expired)
- ✓ Detail modal with metadata, lifecycle events timeline, promote button
- ✓ Link to `/api/artifacts` + `/api/artifacts/:id` + `/api/artifacts/:id/promote`
- ✓ Types added to `$lib/types.ts` (ArtifactListItem, ArtifactDetail, ArtifactEvent, etc.)
- ✓ Wired into App.svelte as tab + route

Acceptance (verified):

- ✓ PM can inspect generated/promoted/expired artifacts from UI.
- ✓ No UI action deletes files without explicit PM-confirmed flow.
- ✓ Promote button calls `POST /api/artifacts/:id/promote` (requires auth).

Non-goals (still deferred):

- No production deploy.
- Retention cron scheduling — bat/ps1 scripts exist, PM decides deployment schedule.

### Batch E — Release Automation Hardening

Priority: low/deferred. Risk: medium-high.

Goal: attach curated release artifacts to GitHub Release/registry later.

Tasks:

- Generate release artifact manifest.
- Attach release bundles only on tag/release flow.
- Optional attestation/SBOM later.

Acceptance:

- Release artifact is tied to git tag.
- Runtime raw logs are never attached as release assets.

Non-goals:

- Not required for local runtime governance.
- Not needed before dashboard/pre-production control surface.

### Recommended Next Work Order

1. Batch A: metadata/retention polish.
2. Batch B: artifact query API.
3. Batch C: promotion MVP.
4. Batch D: dashboard projection.
5. Batch E: release automation later.

If the goal is to move this plan to `achieved/`, complete Batches A-C and split D/E into separate dashboard/release plans.

## Recommended Table Relationship

```text
projects
  -> workspace_sessions
  -> assistant_knowledge
  -> assistant_feedback
  -> signal_audit_trail
  -> llm_metrics
  -> advisor_jobs
       -> advisor_job_stages
       -> artifact_registry
            -> artifact_events
```

## Dashboard Implications

Add or update dashboard tabs:

- Advisor Jobs
- Executor Pool Runs
- Artifact Lifecycle
- Retention Queue
- Promoted Evidence

Dashboard should show:

- job status
- PM approval scope
- allowed files
- worker stage matrix
- conflicts
- patch apply result
- artifact state
- retention expiry

## Why Not Store Raw Artifacts Directly In PostgreSQL?

Not recommended because:

- raw LLM outputs can be large
- patch backups can be large
- DB bloat hurts memory/query performance
- filesystem/object storage is better for payloads
- DB should store digest/path/metadata/state

Store full payload in DB only for small curated summaries or final evidence.

## Why Not Keep Everything In Git?

Not recommended because:

- generated files create noisy diffs
- hashed Vite assets churn every build
- raw worker outputs are not source
- secrets/logs risk increases
- git history grows with low-value artifacts

Git should hold source and curated docs only.

## Why Not Use GitHub Actions Artifacts For Everything?

Not enough because:

- runtime/advisor artifacts may be generated outside CI
- Hermes dashboard needs live query by project/job/state
- Actions artifacts expire and are tied to workflow runs
- PM approval and artifact lifecycle need domain metadata

Use Actions artifacts for CI outputs, not Hermes runtime truth.

## Final Recommendation

Adopt **Postgres-backed Artifact Governance**:

```text
Git = source + curated plans/docs
PostgreSQL = metadata, lifecycle, memory, audit, job truth
Filesystem = raw local payload spool
GitHub Actions = short-term CI artifacts
GitHub Releases/GHCR = promoted release artifacts
```

This is the most compatible path with Hermes v2 because it reuses existing PostgreSQL, keeps git clean, preserves auditability, and gives executor_pool a durable governance trail.

## 2026-06-25 Wiring Gap Closure

### Gap: Advisor Artifact Registry Not Wired (FIXED)

`registerAdvisorArtifacts()` existed in `executor-persistence.ts` but was never called from `advisor-loop.ts`.  
**Fix**: Added call at end of `runAdvisorLoop()` — after `persistJobFinished` + `persistAllStages`,  
filter stages with `artifactPath` or `patchResults`, map to shape `{ role, artifactPath, patchResults }`,  
call `registerAdvisorArtifacts(jobId, projectSlug, stagesWithArtifacts)`.

### Gap: Patch Backup Registry Not Wired (FIXED)

`registerPatchBackups()` existed in `executor-persistence.ts` but was never called from `executor-pool.ts`.  
**Fix**: After patch apply + judge step in `runExecutorPool()`, filter `patchResults` for `applied=true`,  
call `registerPatchBackups(runId, projectSlug, appliedResults)` as background void.

### Gap: Digest Generation Not Used (ALREADY RESOLVED)

`computeFileDigest()` (sha256) is called inside `registerAdvisorArtifacts()`, `registerPatchBackups()`,  
and the executor persistence functions. Digest was computed on insert, but those insert functions  
were never reached from runtime flows. Wiring gaps 1+2 above also close this gap.

### Gap: Retention/Cleanup Script (SCRIPT EXISTS — NEEDS SCHEDULING)

`architecture/scripts/hermes/artifact-retention.ts` is complete (dry-run, live, delete modes,  
orphan detection). NPM scripts exist: `artifact:retention:dry`, `artifact:retention`, `artifact:retention:delete`.  
**Remaining**: Cron/scheduled-task setup. Recommended: Windows Task Scheduler or `cron` (WSL/docker)  
running daily dry-run, weekly with `--delete`.

### Summary

| Gap | Before | After |
|-----|--------|-------|
| Advisor artifact registry | Function exists, never called | Wired into `runAdvisorLoop()` ✓ |
| Patch backup registry | Function exists, never called | Wired into `runExecutorPool()` ✓ |
| Digest generation | `computeFileDigest()` implemented | Reached via wired registry calls ✓ |
| Retention/cleanup | Script complete | Needs cron scheduling only |

## Immediate Next Steps

1. ~~Keep executor_pool implementation focused on worker execution.~~ DONE
2. ~~After executor_pool lands, add `advisor_jobs` + `advisor_job_stages` persistence.~~ DONE
3. ~~Then add `artifact_registry` + retention cleanup.~~ DONE
4. Wire retention cron/scheduled task (daily dry-run, weekly --delete).
5. Phase 7 promotion/release (Batch C-E) remains deferred.

Do not implement all layers at once. Persistence first, lifecycle second, promotion third.
