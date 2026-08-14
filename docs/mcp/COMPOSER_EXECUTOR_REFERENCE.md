# Composer & Executor Reference

Complete reference for `composer_chain`, `parallel_composer_chain`, `executor_pool`, and `executor_dispatch/status`.

Source of truth: `architecture/src/mcp/tool-schemas.ts` + `architecture/src/mcp/tool-handlers.ts`.

There is NO `delegate_task` or `new_task`. All analysis goes through composer tools. Execution goes through executor tools: `executor_pool` for tiny sync work, `executor_dispatch` for long/batch work.

---

## 1. `composer_chain` — Single-role analysis

One LLM call with one role. Use for simple questions needing one expert perspective.

### Required params
| Param | Type | Description |
|-------|------|-------------|
| `question` | string | The analysis question |

### Optional params
| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `role` | enum | planner | architect/planner/reviewer/audit/general |
| `caseId` | string | — | Continue an existing case chain (multi-step analysis) |
| `targets` | string[] | — | Files/folders to scan and include as context |
| `includePaths` | string[] | — | Broader path scan (alternative to targets) |
| `patterns` | string[] | — | Glob filter (e.g. `["*.ts"]`) |
| `excludePaths` | string[] | — | Paths to skip |
| `maxFileChars` | number | — | Max chars per file. Prevents timeout on large files |
| `evidenceWorkers` | boolean | false | Spawn read-only external workers for evidence pre-gathering |
| `evidenceWorkerTools` | enum[] | — | opencode/claude-code |
| `evidenceWorkerCount` | number | 1 | Max workers (1-3) |
| `evidenceWorkerTimeoutMs` | number | 45000 | Worker timeout |

### Returns
- `suggestedNext` — recommended next roles
- `evidenceGaps` — missing evidence noted
- `pmNote` — notes for PM
- `canGoToExecution` — whether execution is ready

### Multi-step chain pattern
```json
// Step 1: architect analysis
{"question":"design review","role":"architect","targets":["src/server.ts"]}
// Returns caseId: "case-abc123"

// Step 2: continue with reviewer
{"question":"design review","role":"reviewer","caseId":"case-abc123"}
```

---

## 2. `parallel_composer_chain` — Multi-role orchestration gate

The main orchestration tool. Runs multiple roles in parallel, aggregates results, handles judging, and optionally hands off to executor.

**Default behavior: read-only analysis.**

### Required params
| Param | Type | Description |
|-------|------|-------------|
| `question` | string | The analysis question/task |

### Core params
| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `mode` | enum | team_review | team_review/execution/file_review/batch_audit |
| `roles` | enum[] | (mode-dependent) | architect/planner/reviewer/audit/qa/general |
| `projectSlug` | string | — | Project routing |
| `pmApproved` | boolean | false | PM approval. Required for batch_audit and executor |

### Context/scan params
| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `targets` | string[] | — | Explicit files/folders to scan |
| `includePaths` | string[] | — | Paths to scan (for batch_audit) |
| `patterns` | string[] | — | Glob patterns. Required for broad batch_audit |
| `includeExtensions` | string[] | — | Filter by extension |
| `excludePaths` | string[] | — | Paths to skip |
| `maxFileChars` | number | — | Max chars per file |
| `maxContextChars` | number | 8000/24000 | Context cap per role |
| `evidenceMode` | enum | packet_only | packet_only/project_evidence/hybrid |

### Timing/reliability params
| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `timeoutMs` | number | 45000 | Per-role timeout (5000-180000) |
| `staggerMs` | number | 2000 (multi-role) / 0 (single) | Delay between role dispatches. Default 2000ms for multi-role to avoid rate-limit stampede; explicit `0` allowed. Use 2000-5000 in production fan-out. |
| `maxRetries` | number | 0 | Retry per role (0-3) |
| `enableFallback` | boolean | true | Try fallback models on timeout/error |

### Async params
| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `dispatch` | boolean | false | Return jobId immediately |
| `async` | boolean | false | Alias for dispatch |

### Judge params
| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `judge` | boolean | false | Enable judge phase |
| `judgeMode` | enum | — | heuristic/llm/hybrid/both |
| `judgeConsolidation` | boolean | false | batch_audit: consolidation judge after all batches |
| `prepareExecutorPack` | boolean | false | batch_audit: produce executor pack WITHOUT executing |

### Executor params (one-gate flow)
| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `executor` | boolean | false | After judge passes, invoke executor_pool |
| `safeExecutor` | boolean | false | Allowlisted commands only |
| `commands` | string[] | — | Validation commands (max 5) |
| `allowedFiles` | string[] | — | Files executor may modify (max 50) |
| `approvalScope` | string | — | PM approval scope (max 200 chars) |
| `applyPatches` | boolean | false | Executor may apply patches |
| `externalWorkers` | boolean | false | Workers may edit within allowedFiles |
| `autoLoop` | boolean | false | Iterative executor refinement. Use with caution |
| `maxLoops` | number | 1 | Max executor iterations (0-3) |

### Evidence worker params
| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `evidenceWorkers` | boolean | false | Read-only workers gather evidence before each role |
| `evidenceWorkerTools` | enum[] | — | opencode/claude-code |
| `evidenceWorkerCount` | number | 1 | Max workers per role (1-3) |
| `evidenceWorkerTimeoutMs` | number | 45000 | Worker timeout |

---

## 3. Mode: `team_review`

**What:** Runs N roles in parallel over the SAME shared context. Aggregates outputs, resolves conflicts deterministically.

**When:** "Review this design", "give me multiple perspectives", small multi-role review. NOT for many source files.

**Default roles:** reviewer, audit, qa

**Executor support:** NO

```json
{
  "question": "review this API design for security concerns",
  "mode": "team_review",
  "roles": ["reviewer", "audit", "qa"],
  "targets": ["docs/api-design.md", "src/routes/auth.ts"],
  "projectSlug": "hermes",
  "pmApproved": true
}
```

**Output:** Per-role summaries, quality scores, conflicts, aggregated verdict.

---

## 4. Mode: `execution`

**What:** Same as team_review but with planning-focused default roles. Does NOT auto-execute.

**When:** "Plan how to implement X", "is this ready to execute?", multi-role planning.

**Default roles:** architect, planner, reviewer, audit

**Executor support:** NO — use `executor_pool` separately after plan approved.

```json
{
  "question": "plan implementation of new auth middleware",
  "mode": "execution",
  "roles": ["architect", "planner", "reviewer", "audit"],
  "targets": ["src/middleware/", "docs/auth-spec.md"],
  "evidenceMode": "project_evidence",
  "projectSlug": "hermes",
  "pmApproved": true
}
```

**Output:** Per-role plans, aggregated verdict, PM checkpoint.

---

## 5. Mode: `file_review`

**What:** Each target file = separate task. All roles run per file with model-slot spread. Per-file judge. Aggregate readiness at end.

**When:** "Review these files", "cek per file", PR-style review.

**Default roles:** reviewer, audit, qa

**Executor support:** YES — if ALL judges pass AND no findings.

**Async rule:** If `targets.length × roles.length > 10` → MUST use `dispatch=true`.

### Example: review only
```json
{
  "question": "review these handler files",
  "mode": "file_review",
  "roles": ["reviewer", "audit", "qa"],
  "targets": ["src/handlers/auth.ts", "src/handlers/payment.ts"],
  "judge": true,
  "judgeMode": "hybrid",
  "projectSlug": "hermes",
  "pmApproved": true,
  "dispatch": true
}
```

### Example: review + validate if clean
```json
{
  "question": "review then typecheck if clean",
  "mode": "file_review",
  "roles": ["reviewer", "audit"],
  "targets": ["src/mcp/tool-handlers.ts"],
  "judge": true,
  "judgeMode": "hybrid",
  "executor": true,
  "safeExecutor": true,
  "commands": ["npm run typecheck"],
  "allowedFiles": ["src/mcp/tool-handlers.ts"],
  "approvalScope": "validate mcp handler",
  "projectSlug": "hermes",
  "pmApproved": true,
  "dispatch": true
}
```

**Executor fires when:** ALL judges pass, NONE skipped/degraded, ZERO findings.

---

## 6. Mode: `batch_audit`

**What:** Scans many files in batches. Each batch reviewed by roles. Normalized findings with severity. Optional consolidation judge and executor pack.

**When:** "Audit whole project", "scan for systemic issues", "forensics".

**Default roles:** reviewer, audit

**Executor support:** YES — if final judge passes.

**Required:** `pmApproved=true`, EITHER `targets` OR `includePaths` + `patterns`

### Batch-specific params
| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `batchSize` | number | 12 | Files per batch |
| `maxBatches` | number | 8 | Max batches |
| `prepareExecutorPack` | boolean | false | Produce executor pack WITHOUT executing |
| `judgeConsolidation` | boolean | false | Consolidation judge after all batches |

### Example: audit only
```json
{
  "question": "audit runtime boundary",
  "mode": "batch_audit",
  "roles": ["reviewer", "audit"],
  "includePaths": ["architecture/src/lib"],
  "patterns": ["*.ts"],
  "excludePaths": ["architecture/src/lib/__tests__"],
  "batchSize": 12,
  "maxBatches": 8,
  "judge": true,
  "judgeMode": "both",
  "prepareExecutorPack": true,
  "projectSlug": "hermes",
  "pmApproved": true,
  "dispatch": true
}
```

### Example: audit + fix if clean
```json
{
  "question": "audit and fix lint issues",
  "mode": "batch_audit",
  "roles": ["reviewer", "audit"],
  "includePaths": ["src"],
  "patterns": ["*.ts"],
  "batchSize": 10,
  "judge": true,
  "judgeMode": "heuristic",
  "executor": true,
  "safeExecutor": true,
  "commands": ["npm run lint"],
  "allowedFiles": ["src/handlers/auth.ts"],
  "approvalScope": "fix lint",
  "projectSlug": "hermes",
  "pmApproved": true,
  "dispatch": true
}
```

**Executor fires when:** finalJudge.verdict = pass, NOT degraded, allowedFiles present.

---

## 7. Async / Dispatch Rules

| Condition | Action |
|-----------|--------|
| `targets × roles > 10` | MUST use `dispatch=true` |
| Any broad `batch_audit` | Strongly recommended |
| `file_review` with >3 files | Recommended |
| Sync calls | Hard 55s timeout — will fail if slow |

Auto-dispatch fires when estimated role calls > 10.

Poll with: `parallel_composer_status({ jobId: "composer-..." })`

---

## 8. `executor_pool` — Direct execution

Use when:
- Task is mechanical (pattern replacement, known template)
- PM explicitly asks execution
- You have plan/scope/allowedFiles from prior analysis

Do NOT use for analysis/audit/planning.

### Required
| Param | Type | Description |
|-------|------|-------------|
| `pmApproved` | boolean | Must be true |
| `approvalScope` | string | Non-empty, max 200 chars |
| `allowedFiles` | string[] | Max 50 files |

### Optional
| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `task` | string | — | Task description |
| `patches` | array | [] | Direct text replacement patches |
| `safeExecutor` | boolean | false | Allowlisted commands only |
| `commands` | string[] | — | Validation commands (max 5) |
| `externalWorkers` | boolean | false | External LLM workers edit files |
| `workerCount` | number | 1 | Max workers (1-8) |
| `workerTools` | enum[] | — | opencode/claude-code |
| `projectSlug` | string | — | Project routing |

### Safe command allowlist
```
npm test ...
npm run typecheck
npm run lint
npm run build
npx tsc --noEmit
```

### Example: validation only
```json
{
  "task": "run typecheck",
  "patches": [],
  "allowedFiles": ["src/server.ts"],
  "pmApproved": true,
  "approvalScope": "validate server",
  "safeExecutor": true,
  "commands": ["npm run typecheck"],
  "projectSlug": "hermes"
}
```

### Example: patches
```json
{
  "task": "rename getUserById to findUserById",
  "patches": [
    {"path": "src/users.ts", "oldString": "getUserById", "newString": "findUserById"},
    {"path": "src/routes.ts", "oldString": "getUserById", "newString": "findUserById"}
  ],
  "allowedFiles": ["src/users.ts", "src/routes.ts"],
  "pmApproved": true,
  "approvalScope": "rename function",
  "projectSlug": "hermes"
}
```

### Example: external workers
```json
{
  "task": "implement error handling",
  "patches": [],
  "allowedFiles": ["src/middleware/auth.ts"],
  "pmApproved": true,
  "approvalScope": "add error handling",
  "externalWorkers": true,
  "workerCount": 1,
  "workerTools": ["opencode"],
  "projectSlug": "hermes"
}
```

---

## 9. `executor_dispatch` / `executor_status` — Async execution

Use when:

- More than 2 files
- External workers
- Build/test commands likely >30s
- Any job that may exceed MCP/client sync timeout

### Dispatch contract

`executor_dispatch` accepts the same core args as `executor_pool` and returns immediately:

```json
{
  "jobId": "exec-...",
  "status": "queued",
  "statusTool": "executor_status",
  "pollIntervalMs": 5000,
  "task": {
    "taskId": "exec-...",
    "status": "working",
    "statusMessage": "Executor job queued.",
    "pollInterval": 5000
  }
}
```

### Status contract

Poll with:

```json
{"jobId":"exec-..."}
```

`executor_status` returns the stored job plus:

- `progress.phase`
- `progress.progress` (0..1)
- `progress.message`
- `progress.elapsedMs`
- `progress.filesChanged` (capped)
- `task` MCP-compatible view
- `pollIntervalMs`

### Notifications

MCP server emits best-effort JSON-RPC notifications for dispatched executor/composer jobs:

- `notifications/progress`
- `notifications/tasks/status`

Rules:

- Notifications are optional; polling is source of truth.
- Notification failure must never fail the job.
- Watch duration is capped by `HERMES_MCP_JOB_WATCH_MAX_MS` (default 30 minutes).

### Example: async external worker

```json
{
  "task": "refactor table components",
  "patches": [],
  "allowedFiles": ["src/a.ts", "src/b.ts", "src/c.ts"],
  "pmApproved": true,
  "approvalScope": "refactor table components",
  "externalWorkers": true,
  "workerCount": 1,
  "workerTools": ["opencode"],
  "projectSlug": "my-monorepo"
}
```

After dispatch, poll every `pollIntervalMs` or 30-60s.

---

## 10. Recovery

| Problem | Solution |
|---------|----------|
| Timeout | Use `dispatch=true`, reduce `maxFileChars`, increase `timeoutMs` |
| Rate-limit | Increase `staggerMs` to 2000-5000 |
| Model failures | Set `enableFallback=true`, increase `maxRetries` to 1-2 |
| High-risk/critical | Fail closed, report PM, do not invent answer |
| Non-critical | Fallback to repo evidence, mark degraded |

---

## 11. Judge Behavior

| Judge | Where | Notes |
|-------|-------|-------|
| Per-file judge | `file_review` | After roles finish per file; heuristic or LLM |
| Batch judge | `batch_audit` | After each batch |
| Consolidation judge | `batch_audit` | Heuristic only |
| Worker Judge | `executor_pool` | After patch merge, deterministic conflict check |

Conflict resolution in `team_review`/`execution` uses deterministic `resolveConflicts()`. No LLM majority voting in MCP path.
