# Phase 5 Batch 4.2 — Source Path Restructure Plan

Status: ACHIEVED — 4.2.A-F DONE
Created: 2026-07-02
Updated: 2026-07-03

---

## Completed Phases (4.2.A → 4.2.E)

### Current State (after 4.2.E)

```
architecture/src/                      # RENAMED from architecture/scripts/hermes/
├── lib/                               # grouped by domain (Phase 4.2.F DONE)
│   ├── core/ persistence/ context/ composer/ analysis/ tools/
│   ├── search/ integrations/ conversation/ security/ commands/
│   └── reporting/ server/ validation/ http/ __tests__/
├── routes/                            # 17 files — HTTP route handlers
├── mcp/                               # 3 files — MCP handlers/schemas
├── dashboard/                         # 4 files — static dashboard assets
├── cli/                               # 20 files — tooling scripts (grouped)
├── server.ts                          # main HTTP server
├── mcp-server.ts                      # MCP server
├── telegram.ts                        # Telegram gateway
├── executor-runner.ts                 # async executor worker
└── event-types.ts                     # shared types
```

### Execution Log

| Phase | Action | Files | Commit |
|-------|--------|------:|--------|
| 4.2.A | Delete junk (`node_modules/.vite/`, one-off scripts) | 2 deleted | `fc4be47` |
| 4.2.B | Merge `http/` → `lib/http/` | 3 moved, 17 imports | `81fed0c` |
| 4.2.C | Group tooling → `cli/` | 20 moved | `897cab6` |
| 4.2.D | Rename entrypoints | 3 renamed | `ad72d0e` |
| 4.2.E | Rename folder → `architecture/src/` | 213 files | `14295a2` |

---

## Phase 4.2.F — Group lib/ internals (DONE)

Completed: `architecture/src/lib/` is grouped into domain folders (`core/`, `persistence/`, `context/`, `composer/`, `analysis/`, `tools/`, `search/`, `integrations/`, `conversation/`, `security/`, `commands/`, `reporting/`, `server/`, `validation/`, `http/`, `__tests__/`).

### Problem

Before 4.2.F, `lib/` had 106 files flat — hard to navigate, no logical grouping.

### Target Structure

```
lib/
├── core/              # Core runtime & orchestration
│   ├── orchestrator.ts
│   ├── orchestrator-answer-utils.ts
│   ├── orchestrator-formatters.ts
│   ├── llm.ts
│   ├── runtime-config.ts
│   ├── runtime-state.ts
│   ├── domain.ts
│   ├── constants.ts
│   └── utils.ts
│
├── persistence/       # Database & artifact persistence
│   ├── executor-persistence.ts
│   ├── executor-persistence-internal.ts
│   ├── executor-job-persistence.ts
│   ├── executor-pool.ts
│   ├── executor-dispatch.ts
│   ├── artifact-lifecycle.ts
│   ├── artifact-query.ts
│   ├── artifact-registry.ts
│   ├── artifact-retention.ts
│   ├── advisor-persistence.ts
│   ├── advisor-job-state.ts
│   └── advisor-loop.ts
│
├── context/           # Context building & compression
│   ├── context-pack.ts
│   ├── context-builder.ts
│   ├── context-budget.ts
│   ├── compression-cache.ts
│   ├── cache-manager.ts
│   ├── tokenizer.ts
│   └── essence-generator.ts
│
├── composer/          # Composer chain & analysis
│   ├── composer-chain.ts
│   ├── composer-judge-pool.ts
│   ├── aggregator.ts
│   ├── conflict-resolver.ts
│   ├── critic.ts
│   ├── qa.ts
│   └── feedback-loop.ts
│
├── analysis/          # Audit, policy, risk analysis
│   ├── audit-consolidation-judge.ts
│   ├── audit-normalizer.ts
│   ├── audit-patch-planner.ts
│   ├── audit-trail.ts
│   ├── policy-audit.ts
│   ├── policy-matrix.ts
│   ├── risk-heuristic.ts
│   ├── escalation-tier.ts
│   └── project-forensics.ts
│
├── tools/             # MCP tools & gates
│   ├── action-gate.ts
│   ├── gate.ts
│   ├── reconcile.ts
│   ├── mission-classifier.ts
│   ├── project-context-router.ts
│   ├── task-router.ts
│   ├── task-source.ts
│   ├── task-swarm.ts
│   ├── signal-detector.ts
│   ├── signal-rules.ts
│   └── ownership.ts
│
├── search/            # Search, retrieval, RAG
│   ├── search.ts
│   ├── registry-index.ts
│   ├── md-index.ts
│   ├── code-index.ts
│   ├── file-scanner.ts
│   ├── scanners.ts
│   ├── raw-rag.ts
│   ├── rag-format.ts
│   ├── coverage.ts
│   ├── metadata-source.ts
│   ├── brief-curated.ts
│   └── evidence-collector.ts
│
├── integrations/      # External service integrations
│   ├── graphify.ts
│   ├── mysterium.ts
│   ├── nine-router.ts
│   ├── nine-router-helpers.ts
│   ├── nine-router-http.ts
│   ├── nine-router-paths.ts
│   ├── external-worker.ts
│   ├── worker-contract.ts
│   └── model-discovery.ts
│
├── conversation/      # Chat & memory
│   ├── conversation.ts
│   ├── memory.ts
│   ├── intent.ts
│   ├── small-talk.ts
│   ├── pm-persona.ts
│   ├── quiet-assistant.ts
│   ├── handoff.ts
│   └── workspace-state.ts
│
├── security/          # Security & redaction
│   ├── redaction.ts
│   ├── repo-security.ts
│   └── repo-tools.ts
│
├── commands/          # Command system
│   ├── command-loader.ts
│   ├── commands.ts
│   ├── hooks.ts
│   ├── hook-builtins.ts
│   └── skill-loader.ts
│
├── reporting/         # Reports & dashboards
│   ├── reports.ts
│   ├── alerts.ts
│   ├── control-room.ts
│   ├── dashboard-payloads.ts
│   ├── smoke-checklist.ts
│   ├── decision-rationale.ts
│   ├── diff-awareness.ts
│   ├── impl-events.ts
│   └── structured-output.ts
│
├── server/            # Server utilities
│   ├── server-helpers.ts
│   ├── llm-metrics.ts
│   └── mcp-redirect-stdout.ts
│
├── validation/        # PR & skill validation
│   └── skill-pr-validation.ts
│
├── http/              # HTTP utilities (already grouped)
│   ├── cors.ts
│   ├── errors.ts
│   └── json.ts
│
└── __tests__/         # Tests (keep flat, mirrors old structure)
    └── *.test.ts
```

### Execution Sub-phases

| Sub-phase | Action | Files | Risk |
|-----------|--------|------:|------|
| 4.2.F.1 | Create folder structure | 0 | LOW |
| 4.2.F.2 | Move `core/` files | 9 | MEDIUM |
| 4.2.F.3 | Move `persistence/` files | 12 | HIGH (many cross-imports) |
| 4.2.F.4 | Move `context/` files | 7 | MEDIUM |
| 4.2.F.5 | Move `composer/` files | 7 | MEDIUM |
| 4.2.F.6 | Move `analysis/` files | 9 | LOW |
| 4.2.F.7 | Move `tools/` files | 11 | MEDIUM |
| 4.2.F.8 | Move `search/` files | 12 | MEDIUM |
| 4.2.F.9 | Move `integrations/` files | 9 | LOW |
| 4.2.F.10 | Move `conversation/` files | 8 | LOW |
| 4.2.F.11 | Move `security/` files | 3 | LOW |
| 4.2.F.12 | Move `commands/` files | 5 | LOW |
| 4.2.F.13 | Move `reporting/` files | 9 | LOW |
| 4.2.F.14 | Move `server/` + `validation/` files | 4 | LOW |
| 4.2.F.15 | Update all imports (~500) | 0 | HIGH |
| 4.2.F.16 | Update tests | 41 | MEDIUM |

**Total:** 106 files reorganized, ~500+ import updates

### Impact Analysis

**High-risk files (many dependents):**
- `orchestrator.ts` — imported by 15+ files
- `llm.ts` — imported by 20+ files
- `runtime-config.ts` — imported by 30+ files
- `utils.ts` — imported by 40+ files
- `executor-persistence.ts` — imported by 10+ files

**Strategy:**
1. Move files in dependency order (leaves first, roots last)
2. Barrel re-exports from `lib/index.ts` for backward compat
3. Or: update all imports in one pass (riskier but cleaner)

### Verification

After each sub-phase:
1. `npm run typecheck`
2. `npm run test`

After 4.2.F complete:
1. All above
2. `npm run hermes:v2:server` — must start
3. `npm run hermes:mcp` — must start

---

## Docs Update (deferred)

370+ docs still reference `architecture/scripts/hermes/`. Options:
1. Update all → high churn, historical accuracy lost
2. Leave as-is → docs become historical record
3. Update active docs only (`docs/plans/`, `AGENTS.md`, `README.md`)

**Decision:** Deferred. Focus on code first.

---

## PM Decision Required for 4.2.F

1. Proceed with lib/ grouping? (heavy refactor, ~500 imports)
2. Use barrel re-exports for backward compat?
3. Batch all moves in one commit or separate per group?
