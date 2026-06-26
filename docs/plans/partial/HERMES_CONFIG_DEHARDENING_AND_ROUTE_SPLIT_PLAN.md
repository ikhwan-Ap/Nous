# Hermes Config Dehardening and Route Split Plan

Status: open
Created: 2026-06-25
Owner: PM
Scope: Hermes v2 hardcoded defaults, tracked secret exposure, oversized route/server files, route/module split strategy

## Executive Summary

Hermes has two maintainability risks that should be handled after the current artifact persistence Batch A/B/C work stabilizes:

1. hardcoded local/project defaults are spread across runtime code, scripts, tests, docs, and config.
2. several files are too large, especially `hermes-v2-server.ts`, which now mixes bootstrap, middleware, route handlers, queue state, dashboard APIs, Graphify, smoke, alerts, artifacts, advisor, and executor endpoints.

This is not one refactor task. Treat it as two lanes:

| Lane | Goal | Risk | Priority |
|---|---|---|---|
| Secret/redaction | split out to `docs/plans/HERMES_H0_SECRET_REDACTION_AND_ROTATION_PLAN.md` | high | P0 |
| Runtime config centralization | stop new hardcoded defaults in runtime core | medium | P1 |
| Route split | reduce god files without behavior change | medium | P1 |
| Legacy script quarantine | label/contain SmartPOS-specific old scripts | low-medium | P2 |
| Dashboard/component split | reduce large UI files after API stabilizes | medium | P2 |

Do not mix this with artifact persistence Batch A/B/C commits unless the change is required by that batch.

## Current Audit Snapshot

### Hardcode Search Summary

Rough scan patterns:

```text
my-monorepo
localhost / 127.0.0.1
8731 / 5678
Hermes-Nous / Planner / Executor
D:/ or D:\ paths
postgresql://postgres:password
sk-* tokens
```

Findings:

- Runtime/code search has hundreds of matches, but many are tests/docs/legacy scripts.
- Real source-secret risk is not currently obvious in runtime TS, but tracked logs/docs contain historical `sk-*` text.
- `.env` contains real local secrets but is ignored; do not commit it.
- `audit/ledger.jsonl` contains a historical user message with a real-looking key string.
- `config/project-profiles.json` contains an absolute SmartPOS path.
- `hermes-v2-server.ts` still uses many inline defaults such as `my-monorepo`, `8731`, `Planner`, `Executor`, and `localhost` parsing base URLs.

### Largest Source Files

Current line-count hotspots:

| Lines | File | Notes |
|---:|---|---|
| 3286 | `architecture/scripts/hermes/hermes-v2-server.ts` | biggest god file; route split needed |
| 2020 | `architecture/scripts/hermes/dashboard/dashboard.js` | legacy dashboard JS; consider archive/split after Svelte parity |
| 1802 | `architecture/scripts/hermes/hermes-mcp-server.ts` | MCP tools and handlers mixed |
| 1256 | `architecture/scripts/hermes/lib/orchestrator.ts` | answer flow core; split only with tests |
| 923 | `architecture/scripts/hermes/telegram-assistant.ts` | gateway + handlers mixed |
| 901 | `architecture/scripts/hermes/lib/executor-persistence.ts` | persistence + artifact lifecycle + query helpers mixed |
| 828 | `architecture/scripts/hermes/lib/composer-chain.ts` | composer flow; split after route work |
| 811 | `architecture/scripts/hermes/lib/memory.ts` | memory CRUD/analytics/promotion mixed |
| 708 | `src/components/tabs/ControlRoom.svelte` | UI split candidate |
| 689 | `src/lib/types.ts` | generated/shared types can be grouped |

## Classification Rules

### Critical Hardcode

Fix immediately or explicitly waive:

- real API keys, tokens, secrets in tracked files.
- live database credentials in tracked files.
- absolute production paths in runtime code without env/config override.
- write/executor behavior controlled only by inline constants.

### Medium Hardcode

Fix during config centralization:

- `my-monorepo` default in runtime core.
- fixed local service URLs in runtime core.
- model alias defaults in multiple entry points.
- absolute local project paths in config.

### Acceptable For Now

Do not churn unless already touching file:

- test fixtures using `my-monorepo`.
- docs examples using localhost.
- legacy batch scripts that are explicitly SmartPOS-only.
- model names in tests.

## Batch H0 — Secret And Log Redaction

Status: split out.

Tracked separately in `docs/plans/HERMES_H0_SECRET_REDACTION_AND_ROTATION_PLAN.md` because final closure may require PM-only/manual actions: token rotation, GitHub/remote history review, and smoke verification that LLM providers still work after any key change.

Do not rotate or rewrite secrets automatically from this route-split plan.

## Batch H1 — Runtime Config Centralization

**Status: ACHIEVED (2026-06-25).**

Priority: P1. Risk: medium.

Goal: stop spreading defaults across server/gateway files.

New module:

```text
architecture/scripts/hermes/lib/runtime-config.ts
```

Centralize:

- `DEFAULT_PROJECT_SLUG`
- `DEFAULT_HERMES_PORT`
- `DEFAULT_N8N_BASE_URL`
- default model aliases
- URL parsing base for local request parsing
- local dashboard bind display helper

Tasks:

- Add `runtime-config.ts` with typed defaults and env parsing helpers.
- Replace inline defaults in `hermes-v2-server.ts` first.
- Replace inline defaults in `telegram-assistant.ts` and `hermes-mcp-server.ts` next.
- Keep test fixtures unchanged unless failing.

Acceptance:

- `hermes-v2-server.ts` no longer declares model/port/project defaults inline.
- `npm run typecheck` passes.
- Existing `.env.example` documents the same defaults.

Non-goals:

- No behavior change.
- No route split yet.

## Batch H2 — SmartPOS Specific Script Quarantine

**Status: ACHIEVED (2026-06-25).**

Priority: P2. Risk: low.

Goal: make old SmartPOS-only scripts obvious and stop treating their hardcodes as runtime debt.

Tasks:

- Move or label scripts like:
  - `batch2-*`
  - `raw-rag-batch1.ts`
  - `phase2-*`
  - `phase3-curated-*`
- Add file header:

```text
// SmartPOS-specific historical/eval script. Not generic Hermes runtime.
```

- Optionally move to:

```text
architecture/scripts/hermes/legacy-smartpos/
```

Acceptance:

- Runtime hardcode audit can exclude `legacy-smartpos/`.
- No imports from server/runtime depend on moved scripts.

Non-goals:

- No script behavior rewrite.

## Batch R1 — Thin Server Route Split

Priority: P1. Risk: medium-high. Do after artifact Batch A/B/C is committed.

Goal: reduce `hermes-v2-server.ts` from 3.2k lines by extracting route groups with minimal behavior change.

Target structure:

```text
architecture/scripts/hermes/http/
  errors.ts
  auth.ts
  cors.ts
  json.ts
  response.ts

architecture/scripts/hermes/routes/
  advisor-routes.ts
  executor-pool-routes.ts
  artifact-routes.ts
  graphify-routes.ts
  project-routes.ts
  dashboard-routes.ts
  smoke-routes.ts
  alerts-routes.ts
  control-room-routes.ts
```

Migration approach:

1. Add `http/*` helpers first, no route movement.
2. Move one low-risk route group at a time.
3. Keep route signatures thin: `(req, res, ctx) => Promise<boolean>`.
4. `hermes-v2-server.ts` keeps bootstrap/env/server listen only.

First extraction candidates:

| Route group | Why first |
|---|---|
| artifact routes | new/small, matches Batch B |
| executor-pool job read routes | isolated DB reads |
| alerts routes | already backed by lib helpers |
| graphify routes | bounded module already exists |

Avoid first:

- `/v1/chat/completions`
- session resolution
- advisor queue implementation
- smoke checklist mutation routes

Acceptance:

- No API behavior change.
- `npm run typecheck` passes.
- At least one route group moved with tests or smoke curl.
- `hermes-v2-server.ts` line count decreases.

Non-goals:

- No conversion to Express/Fastify.
- No large framework migration.

## Batch R2 — MCP Server Tool Split

**Status: ACHIEVED (R2A-R2B.5 complete, 2026-06-26).**

Priority: P2. Risk: medium.

Goal: reduce `hermes-mcp-server.ts` from 1.8k lines.

Tasks:

- [x] R2A: Extract tool schemas to `mcp/tool-schemas.ts` and wire `tools/list` / `initialize` to the shared module.
- [x] R2B.0: Define explicit `McpHandlerContext` API in `mcp/handler-context.ts`.
- [x] R2B.1: Add `mcp/tool-handlers.ts` registry and wire fallback into `hermes-mcp-server.ts`.
- [x] R2B.2: Move 8 low-dependency handlers behind adapters.
- [x] Keep server transport/bootstrap in `hermes-mcp-server.ts` while moving handlers behind adapters.
- [x] R2B.3: Move repo tool handlers.
- [x] R2B.4: Move context/memory/LLM handlers.
- [x] R2B.5: Move composer/executor handlers, including `parallel_composer_chain`.

### R2B Execution Plan — Handler Adapter Split

Do not retry direct copy/paste extraction of the full `handleToolCall()` switch. The inline handlers currently rely on server-local globals, helper functions, and mixed input/output shapes. R2B must first introduce a small adapter boundary, then move handler groups in low-risk batches.

Target files:

```text
architecture/scripts/hermes/mcp/handler-context.ts
architecture/scripts/hermes/mcp/tool-handlers.ts
architecture/scripts/hermes/hermes-mcp-server.ts
```

#### R2B.0 — Add Handler Context Contract

Status: achieved. `handler-context.ts` exists and typecheck/smoke passed.

Goal: make handler dependencies explicit before moving behavior.

Add `mcp/handler-context.ts` with small shared types:

```ts
export type McpToolArgs = Record<string, unknown>;
export type McpToolHandler = (args: McpToolArgs) => Promise<unknown> | unknown;

export type McpHandlerContext = {
  hermesRoot: string;
  monorepoRoot: string;
  projectSlug: string;
  llm: unknown;
  llmRoles: string[];
  artifactRegistry: unknown;
  flowBriefs: unknown;
  flowFromText: (text: string) => string | null;
};
```

Refine `unknown` types only when needed by moved handlers. Avoid importing from `hermes-mcp-server.ts` to prevent circular dependencies.

#### R2B.1 — Add Handler Registry With Fallback

Status: achieved. `tool-handlers.ts` exists with 8 handlers wired through fallback; typecheck/smoke passed.

Goal: allow partial extraction while the legacy switch remains intact.

Add `mcp/tool-handlers.ts`:

```ts
import type { McpHandlerContext, McpToolArgs, McpToolHandler } from './handler-context.js';

export function createToolHandlers(ctx: McpHandlerContext): Record<string, McpToolHandler> {
  return {
    runtime_state: () => runtimeStateSummary(),
  };
}
```

Wire in `hermes-mcp-server.ts`:

```ts
const MCP_HANDLER_CONTEXT = { ... } satisfies McpHandlerContext;
const MCP_HANDLERS = createToolHandlers(MCP_HANDLER_CONTEXT);

async function handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown> {
  const handler = MCP_HANDLERS[name];
  if (handler) return handler(args);
  switch (name) {
    // legacy fallback remains during R2B
  }
}
```

Do not move `dispatch()`, signal policy, JSON-RPC response formatting, or tool output budget handling in R2B. Those stay in `hermes-mcp-server.ts`.

#### R2B.2 — Move Low-Dependency Handlers First

Status: achieved. The 8 low-dependency handlers below are now served from `mcp/tool-handlers.ts`; typecheck/smoke passed.

Move only these handlers in the first functional batch:

```text
runtime_state
classify_project_context
retrieval_failure_message
posture_footer
action_gate
mission_boundary_check
registry_lookup
list_briefs
```

Why first:

- no LLM calls.
- no artifact writes.
- no executor behavior.
- small input validation.
- low chance of output shape drift.

Acceptance for R2B.2:

- `npm run typecheck` passes.
- `tools/list` output unchanged.
- sample `tools/call` for each moved handler returns same shape as before.
- `hermes-mcp-server.ts` line count decreases.

#### R2B.3 — Move Repo Tool Handlers

Move repo handlers only after R2B.2 is stable:

```text
repo_status
repo_diff_stat
repo_diff_files
repo_diff_hunks
repo_show_commit
repo_recent_commits
repo_read_file
repo_search
```

Required helper extraction/adaptation:

```text
projectSlugFromArgs
resolveProjectCwd
sanitizeRepoPath
registryGatePath
safeFilesList
```

Keep registry gating behavior identical for `repo_read_file`. Do not weaken path traversal checks.

Acceptance for R2B.3:

- `npm run typecheck` passes.
- `repo_status` works for default project.
- `repo_read_file` still blocks restricted paths through registry classification.
- `repo_diff_hunks` preserves `maxLines` clamp.

#### R2B.4 — Move Context/Memory/LLM Handlers

Move these only after repo handlers are stable:

```text
governance_memory_search
critique_answer
synthesize_with_role
record_answer_learning
llm_models
compose_context
project_brief
governance_health_check
request_context_compaction
```

Extra caution:

- preserve `isSmallTalk()` deterministic bypass.
- preserve fallback role order.
- preserve token/latency metric recording.
- preserve context chunking thresholds and output metadata.
- preserve non-blocking DB/audit behavior.

#### R2B.5 — Move Composer And Executor Last

Move these last, in separate commits if possible:

```text
composer_chain
parallel_composer_chain
pm_approve_next_role
promote_to_evidence
executor_pool
```

Do not combine with unrelated refactors. These handlers touch PM approval semantics, artifact persistence, external workers, and execution gating.

Mandatory guardrails:

- no change to `pmApproved` semantics.
- no change to `heavyMcpRedirect()` behavior.
- no change to `executor_pool` allowedFiles / approvalScope / safeExecutor gates.
- no change to artifact registry case creation or promotion behavior.
- no change to conflict resolution output shape.

### R2B Smoke Matrix

After each R2B batch, run typecheck and a minimal MCP stdio smoke. Example JSON-RPC lines:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"runtime_state","arguments":{}}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"classify_project_context","arguments":{"question":"status hermes"}}}
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"repo_status","arguments":{"projectSlug":"hermes"}}}
```

For composer/executor batches, add targeted smoke only after PM approval for the scope. Do not perform external worker execution as a route-split validation unless explicitly approved.

### R2B Do Not Do

- Do not move all handlers in one commit.
- Do not import anything from `hermes-mcp-server.ts` into `mcp/tool-handlers.ts`.
- Do not move JSON-RPC `dispatch()` in R2B.
- Do not move signal preflight / `enforceSignalToolPolicy()` in R2B.
- Do not move output budget handling in R2B.
- Do not rewrite handler input schemas; R2A already owns schema extraction.
- Do not change tool names, response shape, or error text unless a test proves the old behavior is wrong.
- Do not touch secret redaction or runtime config in the same commit.

Acceptance:

- MCP server starts. **Yes.**
- Tool list unchanged. **Yes.**
- Typecheck passes. **Yes.**
- Smoke test passes after R2B.0/R2B.1 wiring. **Yes.**
- `hermes-mcp-server.ts` line count decreases after schema and handler extraction. **Yes.**

**R2 closure note:**

1. Batch complete in code.
2. Keep future MCP work incremental; do not re-grow `hermes-mcp-server.ts` into a handler switch again.
3. If more tool families are added, place logic in `mcp/tool-handlers.ts` or narrower submodules first.

## Batch R3 — Persistence Module Split

**Status: ACHIEVED (2026-06-25).**

Priority: P2. Risk: medium.

Goal: reduce `executor-persistence.ts` from ~900 lines after Batch A/B/C settles.

Target split:

```text
lib/executor-persistence-internal.ts  (pool, types, helpers)
lib/executor-job-persistence.ts       (job CRUD)
lib/artifact-lifecycle.ts             (promote/expire/register/knowledge bridge)
lib/artifact-query.ts                 (list/detail read-only)
lib/artifact-retention.ts             (batch expire/purge/backfill + CLI expireStaleArtifacts/expireOrphanedPatchBackups)
lib/executor-persistence.ts           (barrel re-exports)
```

Acceptance:

- Public API remains stable or re-exported from `executor-persistence.ts`. **Yes.**
- Typecheck passes. **Yes.**

## Batch U1 — Dashboard File Split

Priority: P2. Risk: medium.

Goal: split large UI files after API shape stabilizes.

Targets:

- `src/components/tabs/ControlRoom.svelte`
- `src/components/tabs/Workers.svelte`
- `src/components/tabs/Smoke.svelte`
- legacy `architecture/scripts/hermes/dashboard/dashboard.js`

Acceptance:

- UI still loads desktop/mobile.
- No blank panels.
- Build passes.

## Recommended Order

1. Finish current artifact Batch A/B/C.
2. Batch H0: split to PM/manual-gated secret plan.
3. Batch H1: runtime config centralization.
4. Batch R1: route split, starting with artifact/executor read routes.
5. Batch H2: legacy SmartPOS script quarantine.
6. Batch R2/R3/U1 later.

## Do Not Do

- Do not refactor all hardcodes in one commit.
- Do not move `hermes-v2-server.ts` routes while another agent is editing it.
- Do not rewrite git history without explicit PM decision.
- Do not delete audit logs; redact values if needed.
- Do not change runtime behavior while claiming this is only cleanup.
