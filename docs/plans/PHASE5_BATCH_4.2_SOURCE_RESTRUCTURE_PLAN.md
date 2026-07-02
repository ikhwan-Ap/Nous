# Phase 5 Batch 4.2 — Source Path Restructure Plan

Status: IN_PROGRESS
Created: 2026-07-02
Scope: Restructure `architecture/scripts/hermes/` → `architecture/src/`

---

## Current State

```
architecture/scripts/hermes/           # 34 entries at root level
├── lib/                               # 106 files — core runtime
│   └── __tests__/                     # tests
├── routes/                            # 17 files — HTTP route handlers  
├── mcp/                               # 3 files — MCP handlers/schemas
├── http/                              # 3 files — HTTP utilities (cors, errors, json)
├── dashboard/                         # 4 files — static dashboard assets
├── node_modules/                      # JUNK — .vite/ cache only
├── hermes-v2-server.ts                # ENTRYPOINT — main HTTP server
├── hermes-mcp-server.ts               # ENTRYPOINT — MCP server
├── telegram-assistant.ts              # ENTRYPOINT — Telegram gateway
├── executor-runner.ts                 # ENTRYPOINT — async executor worker
├── event-types.ts                     # SHARED — type definitions
├── run-migration.cjs                  # ONE-OFF — migration script
├── run-migration.js                   # ONE-OFF — migration script (dupe)
├── t016-batch-classify.cjs            # ONE-OFF — old batch classifier
├── security-audit.ts                  # TOOLING — security audit
├── metadata-scaffold.ts               # TOOLING — metadata scaffold
├── metadata-seed.ts                   # TOOLING — metadata seed
├── metadata-query.ts                  # TOOLING — metadata query
├── metadata-load.ts                   # TOOLING — metadata load
├── registry-build.ts                  # TOOLING — registry build
├── registry-db-seed.ts                # TOOLING — registry DB seed
├── task-index-build.ts                # TOOLING — task index build
├── md-index-build.ts                  # TOOLING — MD index build
├── impl-event-record.ts               # TOOLING — impl event recorder
├── decision-rationale-sync.ts         # TOOLING — decision sync
├── artifact-retention.ts              # TOOLING — artifact retention CLI
├── limited-rag-answer.ts              # TOOLING — RAG test
├── limited-rag-eval.ts                # TOOLING — RAG eval
├── matrix-run.ts                      # TOOLING — test matrix
├── hybrid-test-matrix.ts              # TOOLING — governance test matrix
├── project-onboard-check.ts           # TOOLING — project onboard check
├── hermes-v2-assistant-migrate.ts     # TOOLING — migration
├── hermes-v2-memory-inspect.ts        # TOOLING — memory debug
└── hermes-v2-sql.ts                   # TOOLING — SQL utility
```

**Issues:**
1. Path too deep: `architecture/scripts/hermes/` (3 levels)
2. Tooling scripts (17) mixed with entrypoints (4)
3. `http/` only 3 files — merge candidate
4. `node_modules/.vite/` junk — delete
5. One-off scripts should be removed or archived

---

## Target State

```
architecture/src/                      # RENAMED — shorter path
├── lib/                               # core runtime (unchanged internally)
│   ├── __tests__/                     # tests
│   └── http/                          # MERGED from http/ (cors, errors, json)
├── routes/                            # HTTP route handlers (unchanged)
├── mcp/                               # MCP handlers (unchanged)
├── dashboard/                         # static assets (unchanged)
├── cli/                               # NEW — tooling scripts grouped here
│   ├── metadata-scaffold.ts
│   ├── metadata-seed.ts
│   ├── metadata-query.ts
│   ├── metadata-load.ts
│   ├── registry-build.ts
│   ├── registry-db-seed.ts
│   ├── task-index-build.ts
│   ├── md-index-build.ts
│   ├── impl-event-record.ts
│   ├── decision-rationale-sync.ts
│   ├── artifact-retention.ts
│   ├── limited-rag-answer.ts
│   ├── limited-rag-eval.ts
│   ├── matrix-run.ts
│   ├── hybrid-test-matrix.ts
│   ├── project-onboard-check.ts
│   ├── hermes-v2-assistant-migrate.ts
│   ├── hermes-v2-memory-inspect.ts
│   ├── hermes-v2-sql.ts
│   └── security-audit.ts
├── server.ts                          # RENAMED from hermes-v2-server.ts
├── mcp-server.ts                      # RENAMED from hermes-mcp-server.ts
├── telegram.ts                        # RENAMED from telegram-assistant.ts
├── executor-runner.ts                 # async worker (unchanged name)
└── event-types.ts                     # shared types (unchanged)
```

---

## Execution Phases

### Phase 4.2.A — Cleanup junk (safe)
- [ ] Delete `node_modules/.vite/` (build cache)
- [ ] Delete `run-migration.cjs`, `run-migration.js` (one-off, unused)
- [ ] Delete `t016-batch-classify.cjs` (one-off, unused)

### Phase 4.2.B — Merge http/ → lib/http/
- [ ] `git mv http/ lib/http/`
- [ ] Update imports in routes/, server (3 files affected)

### Phase 4.2.C — Group tooling → cli/
- [ ] Create `cli/` folder
- [ ] Move 20 tooling scripts to `cli/`
- [ ] Update package.json scripts (20 entries)

### Phase 4.2.D — Rename entrypoints (optional, cleaner names)
- [ ] `hermes-v2-server.ts` → `server.ts`
- [ ] `hermes-mcp-server.ts` → `mcp-server.ts`
- [ ] `telegram-assistant.ts` → `telegram.ts`
- [ ] Update package.json + docs

### Phase 4.2.E — Rename folder (final)
- [ ] `git mv architecture/scripts/hermes/ architecture/src/`
- [ ] Update ALL 405 references:
  - package.json (28 refs)
  - tsconfig.json (1 ref)
  - scripts/security-audit.ts (1 ref)
  - 5 internal .ts files
  - 370+ docs references

---

## Impact Summary

| Phase | Files moved/deleted | Refs updated | Risk |
|-------|--------------------:|-------------:|------|
| 4.2.A | 3 deleted | 0 | LOW |
| 4.2.B | 3 moved | ~10 | LOW |
| 4.2.C | 20 moved | ~25 | MEDIUM |
| 4.2.D | 3 renamed | ~10 | LOW |
| 4.2.E | 1 folder | 405 | HIGH |

**Total:** ~26 files restructured, ~450 references updated

---

## Verification

After each phase:
1. `npm run typecheck` — must pass
2. `npm run test` — must pass
3. `npm run hermes:v2:server` — must start

After 4.2.E (final):
1. All above
2. `npm run hermes:mcp` — must start
3. `npm run telegram` — must start

---

## Rollback

Each phase is a separate commit. Rollback = `git revert <commit>`.

---

## PM Decision Required

1. Proceed with all phases (A→E)?
2. Skip 4.2.D (entrypoint rename) — keep old names?
3. Skip 4.2.E (folder rename) — defer to later?
