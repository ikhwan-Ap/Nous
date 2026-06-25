# MCP Executor Gate Fix Plan

Status: achieved
Date: 2026-06-25
Scope: hermes-mcp-server.ts
Files: `architecture/scripts/hermes/hermes-mcp-server.ts`

## Problem

`parallel_composer_chain` via MCP has 4 gaps blocking executor unlock when PM approves.

### Gap 1: MCP tool schema incomplete — missing executor flags
Tool schema hanya expose: `question`, `mode`, `roles`, `evidenceMode`, `timeoutMs`, `pmApproved`.
Missing: `applyPatches`, `safeExecutor`, `allowedFiles`, `approvalScope`, `strictWorkerJson`, `autoLoop`, `maxLoops`, `externalWorkers`.
HTTP endpoint `/api/advisor/run` accepts ALL → Cline can't pass via MCP.

### Gap 2: `executorUnlocked` hardcoded false (line 570)
Always false regardless of pmApproved.

### Gap 3: `allowMcpHeavy` gate blocks local execution (line ~1168)
Default false → ALWAYS redirect. When pmApproved=true should bypass redirect → run locally.

### Gap 4: Hardcoded single-project assumptions in redirect
`source: 'mcp-redirect'` static. `projectSlug` not propagated from args. Hermes is multiproject.

## Fix Plan

### Fix 1: Expand parallel_composer_chain tool schema
Add optional params matching HTTP endpoint: `applyPatches`, `safeExecutor`, `allowedFiles`, `approvalScope`, `strictWorkerJson`, `autoLoop`, `maxLoops`, `externalWorkers`. Pass to redirect body AND local handler.

### Fix 2: executorUnlocked = pmApproved
Line 570: `executorUnlocked: false` → `executorUnlocked: body.pmApproved === true`

### Fix 3: pmApproved bypass redirect
When `pmApproved=true` on `parallel_composer_chain`: skip redirect, run `runParallelComposerChain` locally with executor flags. MCP process IS Hermes runtime.

### Fix 4: Multiproject projectSlug propagation
Add `projectSlug` to schema. Pass to redirect body. Remove static source → `mcp-<projectSlug>`.

## Validation

1. TypeScript typecheck passes
2. MCP schema valid (all new params optional)
3. pmApproved=true → local execution
4. pmApproved=false → redirect (read-only)
5. executorUnlocked reflects pmApproved
6. projectSlug in redirect body
7. Existing tools unaffected

## Completion Notes

Status checked against code on 2026-06-25.

Achieved:

- `parallel_composer_chain` MCP schema includes executor flags.
- `executorUnlocked` reflects `pmApproved`.
- `pmApproved=true` bypasses heavy redirect and runs locally.
- `projectSlug` propagates through redirect payload/source.
- Dedicated `executor_pool` MCP tool now exists for execution-lane work.

Remaining:

- None for this MCP gate fix plan.
