# Composer / Executor Routing

Mirror `AGENTS.md` routing. Analysis is composer. Execution is executor/native Cline tools with PM gate.

**Full reference:** `docs/mcp/COMPOSER_EXECUTOR_REFERENCE.md`

## CRITICAL: NO SUB-AGENT DELEGATION FOR MCP TOOLS

When calling Hermes MCP tools (`detect_signal`, `composer_chain`, `parallel_composer_chain`, `executor_pool`, etc.):

- ❌ **DO NOT** use Task tool or spawn sub-agents
- ❌ **DO NOT** delegate to external workers for MCP operations
- ✅ **CALL MCP tools DIRECTLY** in your own conversation context
- ✅ **ALL MCP calls in a session MUST share the same conversation thread**

**Why:** Sub-agents create separate conversation contexts → tool call IDs don't transfer → "No tool call found" errors when using 9router/stateless proxies.

**Example (WRONG):**
```
User: "Run batch audit for SmartPOS"
Agent: "Let me delegate to Task tool..."
  → Task spawns sub-agent
  → Sub-agent calls parallel_composer_chain
  → Tool call ID conflict ❌
```

**Example (CORRECT):**
```
User: "Run batch audit for SmartPOS"
Agent directly calls: parallel_composer_chain({...})
  → Single conversation context
  → Tool calls preserved ✅
```

## Core Rule

- There is no `delegate_task` or `new_task`.
- Analysis/planning/review → composer tools.
- Physical edits/commands → native Cline tools or executor, based on PM instruction.
- `executor` composer role is planning alias only; it does not edit files.

## Quick Routing

| Need | Tool |
|------|------|
| Direct answer | No composer |
| One perspective | `composer_chain` |
| Multi-perspective, same context | `parallel_composer_chain(mode="team_review")` |
| Per-file granular review | `parallel_composer_chain(mode="file_review")` |
| Project-wide forensics | `parallel_composer_chain(mode="batch_audit")` |
| Multi-role planning | `parallel_composer_chain(mode="execution")` |
| Tiny physical write/commands | native Cline tools or `executor_pool` |
| Long/batch physical write/commands | `executor_dispatch`, then poll `executor_status` |

## Composer Tools

### `composer_chain`

Single-role, one LLM call. Use `caseId` to continue multi-step chains.

```json
{"question":"review design","role":"architect","targets":["src/server.ts"]}
```

### `parallel_composer_chain`

| Mode | Use when | Executor? |
|------|----------|-----------|
| `team_review` | Multi-perspective review, same context | NO |
| `execution` | Planning/review preset, not auto-execute | NO |
| `file_review` | Per-file granular review, PR-style | YES if all pass |
| `batch_audit` | Project-wide scan/forensics, PM-gated | YES if pass |

Async rule: if `targets × roles > 10`, use `dispatch=true`, then poll `parallel_composer_status` (DB + filesystem status; polling is source of truth).

Provider/model routing:
- Broad source review → prefer `batch_audit` over large `team_review`.
- Keep roles provider-diverse when mixed pool exists.
- `team_review` is role-parallel, not 20-model voting.
- `batch_audit` is file-batch × role parallel with judge/consolidation.

## Key Params

| Param | Use |
|-------|-----|
| `targets` / `includePaths` | Context files/folders |
| `patterns` | Batch filters, e.g. `["*.ts"]` |
| `maxFileChars` | Avoid huge context |
| `timeoutMs` | Extend slow model timeout |
| `staggerMs` | Avoid rate limits |
| `evidenceMode` | `packet_only`, `project_evidence`, `hybrid` |
| `prepareExecutorPack` | Prepare execution pack without executing |
| `dispatch` | Async job id for heavy work |

## Executor

Direct executor requires:

- `pmApproved=true`
- `approvalScope`
- `allowedFiles`
- Safe/allowed command scope for commands

Use `executor_pool` only for mechanical tasks. Do not use it for analysis.

For >2 files, external workers, builds/tests, or >30s work:

1. Use `executor_dispatch`.
2. Record returned `jobId` if a plan exists.
3. Poll `executor_status(jobId)` every 30-60s or when PM asks.
4. Do not start overlapping executor jobs.
5. Treat `executor_status` as source of truth.

## Executor Safety

- Block: secret-like diff, destructive deletion, registry blocked paths.
- Warn: dirty repo, outside `allowedFiles`, multi-hunk same file, import overlap.
- Never auto-revert worker changes.
- Validate once at end, not per file.

## Roles

| Role | Focus |
|------|-------|
| `architect` | Structure, boundary, design |
| `planner` | Plan, checklist, read-only |
| `reviewer` | Correctness, maintainability |
| `audit` | Safety, governance, risk |
| `qa` | Tests, regression, acceptance |

## Judge Behavior

| Judge type | Where |
|------------|-------|
| Per-file judge | `file_review` |
| Batch judge | `batch_audit` |
| Consolidation judge | `batch_audit` |
| Worker judge | `executor_pool` |

Conflict resolution in `team_review` / `execution` uses deterministic resolver + heuristic quality eval. No LLM majority voting in MCP path.