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

**Status: R2A ACHIEVED / R2B DEFERRED (2026-06-25).**

Priority: P2. Risk: medium.

Goal: reduce `hermes-mcp-server.ts` from 1.8k lines.

Tasks:

- [x] R2A: Extract tool schemas to `mcp/tool-schemas.ts` and wire `tools/list` / `initialize` to the shared module.
- [ ] R2B: Extract handler map to `mcp/tool-handlers.ts`. Deferred because direct inline handler-map extraction causes 40+ API type mismatches. Handler dependencies need an explicit `McpHandlerContext` API first.
- [ ] Keep server transport/bootstrap in `hermes-mcp-server.ts` while moving handlers behind adapters.

Acceptance:

- MCP server starts. **Yes.**
- Tool list unchanged. **Yes.**
- Typecheck passes. **Yes.**
- `hermes-mcp-server.ts` line count decreases after schema extraction. **Yes.**

**Next steps for full R2 closure:**

1. Define `McpHandlerContext` for server state (`HERMES_ROOT`, project slug, LLM client, artifact registry, flow config).
2. Add per-tool adapter wrappers so handler input/output shapes are explicit.
3. Move handlers in small batches, validating `npm run typecheck` and MCP smoke after each batch.

## Batch R3 — Persistence Module Split

Priority: P2. Risk: medium.

Goal: reduce `executor-persistence.ts` from ~900 lines after Batch A/B/C settles.

Target split:

```text
lib/executor-job-persistence.ts
lib/artifact-lifecycle.ts
lib/artifact-query.ts
lib/artifact-retention.ts
```

Acceptance:

- Public API remains stable or re-exported from `executor-persistence.ts`.
- Typecheck and retention dry-run pass.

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
