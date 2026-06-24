# Handoff — Hermes v2 Composer Hybrid + Dashboard Memory Graph

## Status

```txt
HANDOFF_STATUS: READY_FOR_SMOKE_TEST
DATE: 2026-06-13
SCOPE: Hermes v2 runtime / MCP composer / dashboard memory graph
MODE: build completed, verification passed
TYPECHECK: PASS (`npm run typecheck`)
AUTONOMOUS_EXECUTION: false
```

## Executive Summary

Hermes v2 data pipeline sudah lebih sehat untuk smoke test.

Masalah utama sebelumnya:

1. Planner mendapatkan context terlalu miskin dari `synthesize_with_role`.
2. `compose_context` membangun ContextPack kaya, tapi context itu tidak diteruskan ke planner.
3. LLM context cap terlalu besar secara character (`200000 * 2 = 400k chars`).
4. Planner output limit terlalu kecil (`2000`) untuk phase plan panjang.
5. Dashboard Memory Graph memakai layout hierarchical `dagre`, bukan force layout seperti Obsidian.
6. File dashboard baru sempat 404 karena static allowlist server belum mengenal `dashboard-memory-graph.js`.

Semua poin inti sudah ditangani.

## Current Health Verdict

```txt
OVERALL: OK_FOR_SMOKE_TEST
COMPOSER_CONTEXT: OK
PLANNER_CONTEXT: OK
LLM_LIMITS: OK
DASHBOARD_MEMORY_GRAPH: OK
STATIC_ASSET_ALLOWLIST: OK
TYPECHECK: PASS
KNOWN_RUNTIME_REQUIREMENT: restart MCP/server after changes
```

## Changes Completed

### 1. LLM Limit Tuning

File: `config/hermes-llm.json`

Updated role limits:

```txt
architect: input 50k, output 32k
planner:   input 50k, output 16k
audit:     input 50k, output 16k
reviewer:  input 50k, output 8k
rag:       input 50k, output 16k
general:   input 50k, output 16k
executor:  input 50k, output 4k
```

Reason:

- Old input config allowed ~400k chars into `llm.ts`.
- Planner output 2k was too small for route migration / phase planning.
- New cap keeps context practical while allowing long planner answers.

### 2. LLM Context Safety Net

File: `architecture/scripts/hermes/lib/llm.ts`

Current cap:

```ts
const contextTruncated = context.slice(0, Math.min(limit.maxInputTokens * 2, 100_000));
```

Effect:

```txt
MAX_CONTEXT_CHARS_TO_LLM: 100000
```

Also added `finish_reason === 'length'` warning:

```txt
[LLM] Truncated by upstream! finish_reason=length, model=..., provider=..., role=...
```

This makes upstream truncation visible.

### 3. MCP Composer Hybrid Pipeline

File: `architecture/scripts/hermes/hermes-mcp-server.ts`

#### `compose_context`

Now returns a usable context string:

```txt
context: pack.context.trimmed.context
contextSource: compose_context
contextLength: <number>
```

Purpose:

```txt
compose_context(question)
  -> build ContextPack
  -> return routing plan + context string
```

#### `synthesize_with_role`

Now supports optional `context` input.

Flow:

```txt
if args.context exists:
  use provided compose_context context
  contextSource = compose_context
else:
  build internal context
  - searchSources(..., 8 hits)
  - buildContext(..., 48000 chars for planner)
  - recallMemory()
  - scanPriorWork()
  contextSource = internal
```

Smoke-test intended usage:

```txt
1. compose_context(question)
2. synthesize_with_role(question, role=<suggested role>, context=<compose_context.context>)
```

This fixes planner starvation.

### 4. Memory Graph Refactor + Layout Upgrade

Files:

```txt
architecture/scripts/hermes/dashboard/dashboard.js
architecture/scripts/hermes/dashboard/dashboard-memory-graph.js
architecture/scripts/hermes/dashboard/index.html
architecture/scripts/hermes/hermes-v2-server.ts
```

Changes:

- Extracted Memory Graph logic from `dashboard.js` to `dashboard-memory-graph.js`.
- `dashboard.js` reduced from 1779 to ~1498 lines.
- Added Cytoscape cose-bilkent dependencies:

```html
layout-base -> cose-base -> cytoscape-cose-bilkent
```

- Default Memory Graph layout now `cose-bilkent`.
- Layout toggle added:

```txt
cose-bilkent -> cose -> dagre
```

- Server static allowlist now includes:

```txt
dashboard-memory-graph.js
```

## Current Important Files

| Area | File |
|---|---|
| LLM config | `config/hermes-llm.json` |
| LLM call + cap | `architecture/scripts/hermes/lib/llm.ts` |
| MCP composer tools | `architecture/scripts/hermes/hermes-mcp-server.ts` |
| ContextPack builder | `architecture/scripts/hermes/lib/context-pack.ts` |
| Dashboard shell | `architecture/scripts/hermes/dashboard/index.html` |
| Dashboard main | `architecture/scripts/hermes/dashboard/dashboard.js` |
| Memory Graph component | `architecture/scripts/hermes/dashboard/dashboard-memory-graph.js` |
| HTTP dashboard server | `architecture/scripts/hermes/hermes-v2-server.ts` |

## Verified Audit Points

```txt
OK planner token limits: config/hermes-llm.json
OK context cap 100k chars: lib/llm.ts
OK finish_reason length logging: lib/llm.ts
OK dashboard-memory-graph static allowlist: hermes-v2-server.ts
OK cose-bilkent dependency order: dashboard/index.html
OK dashboard-memory-graph.js exists
OK layout toggle exists
OK synthesize_with_role accepts context
OK synthesize_with_role fallback uses 48k planner context
OK synthesize_with_role appends memory recall
OK synthesize_with_role appends prior work scan
OK compose_context returns context string
OK typecheck passed
```

## Smoke Test Checklist

### A. Restart Required

After code change, restart both if active:

```powershell
npm run hermes:mcp
npm run hermes:v2:server
```

Browser dashboard requires hard refresh:

```txt
Ctrl + Shift + R
```

### B. Composer Smoke Test

Expected flow:

```txt
compose_context(question)
  -> returns route.primaryRole, contextSource=compose_context, contextLength > 0

synthesize_with_role(question, role=route.primaryRole, context=context)
  -> returns contextSource=compose_context
  -> planner should not ask for evidence immediately if context is sufficient
```

If `synthesize_with_role` is called without context:

```txt
contextSource=internal
contextLength should be much larger than old 6000-char path when evidence exists
```

### C. Dashboard Smoke Test

Open dashboard:

```txt
/dashboard
```

Memory Graph expected:

```txt
No 404 for dashboard-memory-graph.js
No layoutBase error
No loadMemoryGraph undefined
Default layout: cose-bilkent
Button toggles: cose-bilkent -> cose -> dagre
```

## Known Gaps / Not Yet Done

```txt
1. AGENTS.md still describes old two-step flow but does not explicitly say pass compose_context.context into synthesize_with_role.
2. HERMES_ADVISOR_IN_CHAT remains default false by design.
3. No automated browser test for dashboard memory graph.
4. No integration test for compose_context -> synthesize_with_role context passthrough yet.
5. ContextPack returned as `context` string only, not full raw pack object.
```

## Recommended Next Step

Update `AGENTS.md` instruction so Nous always uses:

```txt
compose_context(question)
then synthesize_with_role(question, role, context=compose_context.context)
```

Add smoke test for MCP flow:

```txt
compose_context returns contextLength > 0
synthesize_with_role with context returns contextSource=compose_context
synthesize_with_role without context returns contextSource=internal
```

## PM Notes

Hermes v2 sekarang lebih baik untuk skenario planner:

- Planner tidak lagi cuma menerima 6000 chars evidence mentah.
- Context dari composer bisa diteruskan langsung ke LLM role.
- Internal fallback lebih kuat: search + memory recall + prior work.
- Output planner jauh lebih long-form friendly.
- Upstream truncation sekarang bisa terdeteksi lewat log.

Verdict:

```txt
DATA_PIPELINE: GOOD_FOR_SMOKE_TEST
PLANNER_STARVATION: FIXED_FOR_MCP_HYBRID_PATH
DASHBOARD_GRAPH: READY_FOR_BROWSER_RETEST
```
