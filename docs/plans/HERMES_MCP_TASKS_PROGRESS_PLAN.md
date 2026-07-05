# HERMES_MCP_TASKS_PROGRESS_PLAN

## Brief
PM wants Hermes MCP long-running composer/executor flows to report progress safely and usefully. Current executor_dispatch works, but UX is pull-only and sync executor_pool can still feel like it hangs/timeouts. Align with MCP native mechanisms instead of custom strict callbacks.

## Status
- [x] Phase 1: Stabilize current executor/composer job state fields
- [x] Phase 2: Add progress snapshots to executor_status / parallel_composer_status
- [x] Phase 3: Add MCP-compatible task model adapter
- [x] Phase 4: Add optional progress/task notifications where host/client supports it
- [x] Phase 5: Update validation tests
- [x] Phase 6: Update AGENTS.md + MCP reference routing docs
- [x] Phase 7: Add status/notification integration coverage
- [x] Phase 8: Decide official MCP `tasks/*` methods vs current tool-level adapter

Current production baseline: status polling + MCP-compatible `task` object + best-effort JSON-RPC notifications. Polling remains source of truth because MCP notifications are optional. Official MCP `tasks/*` methods are not implemented yet.

## Context
MCP spec already provides primitives for this:

- `notifications/progress` for request-scoped progress updates via `progressToken`
- Tasks extension for async work: task creation, `tasks/get`, `tasks/result`, `tasks/cancel`, `notifications/tasks/status`
- Notifications are optional; requestors must not rely on receiving them. Polling remains required fallback.

## Current State
Hermes already has custom async tools:

- `executor_dispatch` → returns `jobId`
- `executor_status(jobId)` → poll result
- `executor_list` → recent jobs
- `parallel_composer_chain(async/dispatch=true)` → returns composer job id
- `parallel_composer_status(jobId)` → poll composer result

Known gaps:

1. `executor_pool` sync can exceed MCP/client timeout for big jobs — mitigated by dispatch-first routing, docs still need update.
2. `executor_dispatch` UX lacked detailed progress — implemented baseline (`phase`, `elapsedMs`, `filesChanged`, artifact pointer where available); stdout/model tails still partial.
3. No MCP-native task shape — implemented tool-level `task` object, but official `tasks/*` protocol methods not implemented.
4. No push notification support — implemented best-effort JSON-RPC notifications; integration coverage still pending.
5. Agents need a standard rule: dispatch first for large jobs, poll until terminal — AGENTS/MCP reference update pending.

## Target Behavior
For any long-running executor/composer job:

1. Tool returns immediately:
   ```json
   {
     "jobId": "exec-...",
     "status": "working",
     "pollInterval": 5000,
     "statusTool": "executor_status"
   }
   ```
2. Status includes progress snapshot:
   ```json
   {
     "jobId": "exec-...",
     "status": "running",
     "phase": "external_worker",
     "elapsedMs": 123456,
     "progress": 0.6,
     "message": "Worker editing 10 files",
     "currentWorker": "opencode",
     "model": "...",
     "lastArtifact": "...result.json",
     "stdoutTail": "...",
     "filesChanged": ["..."]
   }
   ```
3. Optional notification if supported:
   - `notifications/progress`
   - `notifications/tasks/status`
4. Poll fallback always works.

## Implementation Plan

### Phase 1 — Job Progress Snapshot
Add a shared progress type:

```ts
export type HermesJobProgress = {
  phase: 'queued' | 'preflight' | 'external_worker' | 'applying_patches' | 'validating' | 'completed' | 'failed';
  progress?: number;
  total?: number;
  message?: string;
  elapsedMs: number;
  currentWorker?: string;
  model?: string;
  lastArtifact?: string;
  stdoutTail?: string;
  stderrTail?: string;
  filesChanged?: string[];
};
```

Store this in executor job state on every phase transition.

### Phase 2 — Status Tool Enrichment
Enhance:

- `executor_status(jobId)`
- `executor_list(limit)`
- `parallel_composer_status(jobId)`

Return:

- `phase`
- `progress`
- `message`
- `elapsedMs`
- `pollIntervalMs`
- `lastArtifact`
- `stdoutTail/stderrTail` capped/sanitized
- `filesChanged` capped

Do not expose secrets/raw provider payloads.

### Phase 3 — Task Adapter
Add internal mapping:

| Hermes | MCP Task |
|--------|----------|
| `jobId` | `taskId` |
| `queued/running` | `working` |
| `finished` | `completed` |
| `failed` | `failed` |
| `cancelled` | `cancelled` |
| progress message | `statusMessage` |
| suggested poll | `pollInterval` |

Expose either:

- `executor_task_status(jobId)` as compatibility wrapper, or
- extend existing `executor_status` with a `task` object.

Prefer extending existing status first; no new tool unless needed.

### Phase 4 — Optional MCP Notifications
If the MCP runtime exposes notification send API:

- On dispatch accepted: emit `notifications/tasks/status` (`working`)
- On phase update: emit `notifications/progress`
- On terminal: emit `notifications/tasks/status` (`completed/failed/cancelled`)

Rules:

- Best-effort only.
- Never block job on notification failure.
- Rate-limit updates (e.g. 5s min interval).
- Poll remains source of truth.

### Phase 5 — Agent Routing Docs
Update AGENTS / MCP reference:

- Use `executor_dispatch` for >2 files or estimated >30s.
- Use `executor_pool` sync only for tiny mechanical changes.
- After dispatch, agent must record jobId in workspace/plan.
- Poll `executor_status` every 30-60s or when user says “lanjut/status”.
- Do not call a second executor for same scope while first job is running.

### Phase 6 — Documentation Sync (Done)
Files updated:

- `AGENTS.md` executor routing section.
- `docs/mcp/COMPOSER_EXECUTOR_REFERENCE.md` dispatch/status behavior.
- Any tool schema descriptions if needed.

### Phase 7 — Integration Coverage (Done)
Added/updated tests for:

- `executor_status` returns `progress/task/pollIntervalMs` through dispatch/status flow.
- `parallel_composer_status` returns `progress/task/pollIntervalMs` through async composer flow.
- Notification helper emits valid JSON-RPC notification envelopes.
- Notification target detection only accepts known status tools.

### Phase 8 — Official MCP Tasks Decision (Done)
Decision:

- Keep current tool-level adapter (`executor_dispatch` + `executor_status`, `parallel_composer_status`) as production baseline.
- Do not add official `tasks/get`, `tasks/result`, `tasks/cancel`, `tasks/list` yet.
- Reason: current MCP clients in use already call tools; official task methods add API surface without confirmed client UX support.
- Revisit only when client support/requirement is confirmed.

Current adapter still follows MCP task shape in returned `task` object and emits best-effort MCP notification methods.

## Safety Policy
Keep executor usable, not over-strict:

- Block only: secret-like diff, destructive deletion, registry blocked paths.
- Warn only: dirty repo, outside allowedFiles, multiple hunks same file, import overlap.
- Never auto-revert worker changes.
- Validate once at end.
- PM approval + active task + allowedFiles = sufficient execution gate for non-high-risk app code.

## Validation
- Unit: progress snapshot transitions.
- Unit: executor_status returns enriched fields for queued/running/finished/failed.
- Unit: task adapter maps statuses correctly.
- Integration: dispatch long fake worker, poll status until terminal.
- Regression: sync executor not required for long jobs.
- Manual: opencode worker >60s still visible through status polling.

## Open Questions
1. Does current MCP SDK runtime expose notification send API in our server host?
2. Should Hermes implement official `tasks/*` methods, or keep tool-level task wrappers?
3. Should progress artifacts be stored under Hermes project or target project runtime? Proposed: target project runtime for execution artifacts, Hermes evidence mirror for tool-output logs.

## Decision Needed
PM choose implementation depth:

1. **Minimal** — enrich existing dispatch/status only.
2. **Recommended** — enrich status + task adapter + docs.
3. **Full** — add MCP notifications + official task methods if runtime supports it.

Recommended: option 2 first, then option 3 only if client support is confirmed.

## Implementation Result (2026-07-04)
Implemented option 2.

Files:

- `architecture/src/lib/persistence/job-progress.ts` — shared production progress/task adapter.
- `architecture/src/lib/persistence/executor-dispatch.ts` — dispatch/status/list now return enriched `progress`, `task`, `pollIntervalMs`.
- `architecture/src/lib/persistence/composer-dispatch.ts` — composer jobs now expose same progress/task shape.
- `architecture/src/executor-runner.ts` — writes phase-aware running/terminal progress snapshots.
- `architecture/src/lib/__tests__/job-progress.test.ts` — task/progress mapping tests.
- `architecture/src/mcp/job-notifications.ts` — notification envelope helper.
- `architecture/src/lib/__tests__/job-notifications.test.ts` — notification envelope tests.
- `AGENTS.md` — dispatch/status routing guidance.
- `docs/mcp/COMPOSER_EXECUTOR_REFERENCE.md` — async executor/status reference.

Validation:

- `npm run typecheck` — pass.
- `npx tsx --test architecture/src/lib/__tests__/job-progress.test.ts architecture/src/lib/__tests__/job-notifications.test.ts architecture/src/lib/__tests__/executor-pool.test.ts architecture/src/lib/__tests__/batch-audit.test.ts` — 11/11 pass.

Notes:

- No new tool was added; existing status tools are enriched to avoid API sprawl.
- Push notifications intentionally not implemented yet; MCP spec says notifications are optional and polling must remain fallback.
- Folder placement follows existing persistence layout (`architecture/src/lib/persistence`).

## Production Review Adjustment (2026-07-04)
Follow-up hardening after PM review:

- Centralized poll/progress constants in `job-progress.ts`.
- Preserved original queued `createdAt` through `executor-dispatch` → `executor-runner`.
- Async executor status now marks process-completed `needs_pm_review` as terminal `finished`, not infrastructure `failed`.
- DB persistence now uses failed persistence only for actual blocked/error terminal status.
- Removed unused executor-dispatch import.
- Added executor dispatch assertions for `task.status`, `pollIntervalMs`, and terminal progress.

## Notification Implementation (2026-07-04)
Implemented best-effort notification watcher in `architecture/src/mcp-server.ts`:

- Detects tool results with `jobId + statusTool` from executor/composer dispatch.
- Emits `notifications/tasks/status` with MCP-compatible task state.
- Emits `notifications/progress` using `jobId` as `progressToken`.
- Watches both `executor_status` and `parallel_composer_status` via existing handlers.
- Rate-limited by returned `pollIntervalMs` / task poll interval.
- Max watch duration controlled by `HERMES_MCP_JOB_WATCH_MAX_MS` (default 30 minutes).
- Best-effort only; notification failure never fails the job/tool response.
- No new public tool added; no API sprawl.

Validation remains green:

- `npm run typecheck` — pass.
- `npx tsx --test architecture/src/lib/__tests__/job-progress.test.ts architecture/src/lib/__tests__/job-notifications.test.ts architecture/src/lib/__tests__/executor-pool.test.ts architecture/src/lib/__tests__/batch-audit.test.ts` — 11/11 pass.
