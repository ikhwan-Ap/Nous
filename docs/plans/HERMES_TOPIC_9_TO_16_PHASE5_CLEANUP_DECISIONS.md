# Hermes Topic 9-16 Phase 5 Cleanup Decisions

Status: Batch 1 DONE. Batch 2-4 pending.
Updated: 2026-07-02
Scope: Hermes repo only (`D:\App\laragon\www\JS-Project\hermes`). Not SmartPOS product work.

---

## Execution posture

- Inventory first → classify → recommend → PM approve → execute.
- Safe cleanup (no runtime impact) can be batched.
- Destructive delete/move requires separate PM-approved diff.
- Each file classified as: `keep` / `move` / `merge` / `archive` / `delete_candidate`.

---

## A. Root/runtime candidate paths

| Path | Category | Risk | Recommendation | Status |
|------|----------|------|----------------|--------|
| `projects/` | runtime_data | medium | Gitignore only | DONE — untracked, on disk |
| `tmp/` | probe_artifacts | low | delete | DONE — deleted |
| `framework/` | legacy | low | delete | DONE — deleted |
| `tools/myst-network-fix.bat` | one-off | low | delete | DONE — deleted |
| `Dockerfile` | infra | low | move to `infra/` | DONE — moved |
| `docker-compose.nextchat.yml` | infra | low | move to `infra/` | DONE — moved |
| `scripts/security-audit.ts` | tooling | low | verify vs duplicate | Batch 2 |

---

## B. Legacy/stub TS surface

| Path | Category | Risk | Recommendation | Notes |
|------|----------|------|----------------|-------|
| `architecture/scripts/hermes/legacy-smartpos/` | legacy | low | archive | Migration/dry-run helpers from old batch work; not active runtime |
| `architecture/scripts/hermes/projector.stub.ts` | stub | low | delete_candidate | Stub only imported by legacy-smartpos; dead if that folder is archived |
| `architecture/scripts/hermes/noise-filter.stub.ts` | stub | low | delete_candidate | Same as above |

---

## C. Standalone operational/build scripts

These live at `architecture/scripts/hermes/` top level alongside the main server. Need classification:

| Path | Category | Risk | Recommendation | Notes |
|------|----------|------|----------------|-------|
| `telegram-assistant.ts` | runtime_entrypoint | high | keep | Active Telegram gateway; legacy but still used |
| `limited-rag-answer.ts` | tooling | low | verify usage | Standalone RAG test script |
| `limited-rag-eval.ts` | tooling | low | verify usage | Standalone RAG eval script |
| `metadata-load.ts` | tooling | low | keep | Loads topic metadata sources |
| `metadata-query.ts` | tooling | low | keep | Query metadata |
| `metadata-scaffold.ts` | migration | low | archive | One-time scaffold script |
| `metadata-seed.ts` | migration | low | archive | One-time DB seed script |
| `registry-build.ts` | tooling | low | keep | Builds registry index |
| `registry-db-seed.ts` | migration | low | archive | One-time DB seed |
| `md-index-build.ts` | tooling | low | keep | Builds MD index for project |
| `task-index-build.ts` | tooling | low | keep | Builds task index |
| `artifact-retention.ts` | tooling | low | keep | Retention cleanup CLI |
| `decision-rationale-sync.ts` | tooling | low | keep | Syncs decision rationale to DB |
| `hermes-v2-memory-inspect.ts` | tooling | low | keep | Debug/inspect memory |
| `hermes-v2-assistant-migrate.ts` | migration | low | archive | One-time migration |
| `hermes-v2-sql.ts` | tooling | low | keep | SQL utility |
| `matrix-run.ts` | tooling | low | verify usage | Test matrix runner |
| `hybrid-test-matrix.ts` | tooling | low | verify usage | Hybrid test runner |
| `security-audit.ts` | tooling | low | verify vs root duplicate | May be canonical; root `scripts/` may be stale |
| `project-onboard-check.ts` | tooling | low | keep | Project onboarding validator |
| `impl-event-record.ts` | tooling | low | keep | Records implementation events |
| `event-types.ts` | shared_types | low | keep | Shared event type definitions |
| `executor-runner.ts` | runtime_entrypoint | high | keep | Async executor detached worker |
| `hermes-mcp-server.ts` | runtime_entrypoint | high | keep | MCP server entry |
| `hermes-v2-server.ts` | runtime_entrypoint | high | keep | Main HTTP server |

---

## D. lib/* ownership and compat shims

| Path | Category | Risk | Recommendation | Notes |
|------|----------|------|----------------|-------|
| `lib/compression-cache.ts` | compat_shim | low | merge into cache-manager or delete shim | Has "backward compatibility" alias |
| `lib/executor-job-persistence.ts` | compat_shim | medium | verify callers, possibly merge into executor-persistence.ts | Has "legacy compatibility" section |
| `lib/external-worker.ts` | runtime | medium | keep; has "legacy compat" comment but still active | |
| `lib/graphify.ts` | runtime | medium | keep; legacy fallback paths are intentional | Multiple `legacyGraphify*` helpers |
| `lib/advisor-persistence.ts` | runtime | low | keep; "legacy wrapper" is convenience batch method | |
| `lib/advisor-job-state.ts` | runtime | low | keep | Newly extracted from server |
| `lib/smoke-checklist.ts` | runtime | low | keep | Newly extracted from server |
| `lib/dashboard-payloads.ts` | runtime | low | keep | Newly extracted from server |

---

## E. Executor ownership spread

Current state (verified 2026-07-02):

| Component | Path | Role |
|-----------|------|------|
| Core pool logic | `lib/executor-pool.ts` | `runExecutorPool()` — deterministic |
| Persistence layer | `lib/executor-persistence.ts` | DB CRUD for jobs/artifacts |
| Internal persistence | `lib/executor-persistence-internal.ts` | Shared internals |
| Job persistence (legacy) | `lib/executor-job-persistence.ts` | Legacy compat wrapper |
| Async dispatch | `lib/executor-dispatch.ts` | Spawns detached `executor-runner.ts` |
| Detached runner | `executor-runner.ts` | Standalone process, calls `runExecutorPool` |
| HTTP write adapter | `routes/executor-pool-routes.ts` | POST /api/executor-pool/run |
| HTTP read adapter | `routes/executor-routes.ts` | GET /api/executor-pool/jobs/* |
| MCP adapter | `mcp/tool-handlers.ts` | executor_pool, executor_dispatch, executor_status, executor_list |

Ownership rule: core logic stays in `lib/*`; routes/MCP stay thin adapters.

Potential cleanup:
- `routes/executor-routes.ts` + `routes/executor-pool-routes.ts` could merge into one file (read + write).
- `lib/executor-job-persistence.ts` may be redundant vs `lib/executor-persistence.ts` if callers are updated.

---

## F. Route/dashboard legacy

| Path | Issue | Recommendation |
|------|-------|----------------|
| `routes/dashboard-routes.ts` | Serves `/dashboard-legacy*` paths | Keep until dashboard v2 fully replaces; then remove legacy route handler |

---

## G. Deferred by default

- Source path rename from `architecture/scripts/hermes/` → not now.
- Broad repo moves → not now.
- Deleting tracked project evidence → PM decision only.
- Removing Docker/framework/tool files → PM decision only.
- Deleting legacy/stub/helper scripts → only after runtime/test references verified.
- Collapsing compatibility shims → only after callers audited.

---

## H. Recommended execution order

### Batch 1 — Safe (no runtime impact) — DONE

Executed: 2026-07-02 | Commit: Phase 5 Batch 1

**Deleted (233 files removed from tracking):**

| Action | Path | Files removed | Notes |
|--------|------|---------------|-------|
| delete | `framework/` | 11 files | BMAD legacy docs/scripts — confirmed unused |
| delete | `tmp/` | 75 files | Probe artifacts, result JSONs, shell scripts — no deps found |
| delete | `tools/myst-network-fix.bat` | 1 file | Obsolete one-off utility |
| untrack | `projects/` | 144 files | Added to `.gitignore`; files remain on disk for local use |
| move | `Dockerfile` → `infra/Dockerfile` | — | Consolidated infra |
| move | `docker-compose.nextchat.yml` → `infra/docker-compose.nextchat.yml` | — | Consolidated infra |

**PM decisions applied:**
- `framework/` → delete (not archive)
- `tmp/` → delete entirely
- `projects/` → gitignore only (untrack, keep on disk)
- Docker files → move to `infra/`
- `tools/myst-network-fix.bat` → delete
- `legacy-smartpos/` + stubs → skip for now (deferred)
- Executor route merge → skip (different logic, not safe to merge blindly)

**Not included in Batch 1 (deferred):**
- `legacy-smartpos/`, `projector.stub.ts`, `noise-filter.stub.ts` — PM said skip
- Migration scripts (`metadata-scaffold.ts`, etc.) — not yet classified as safe to archive

### Batch 2 — Verify then clean — DONE

All verified. Zero deletions needed.

| Script | Verdict | Reason |
|--------|---------|--------|
| `scripts/security-audit.ts` | KEEP | 5-line wrapper → imports canonical from architecture/ |
| `architecture/.../security-audit.ts` | KEEP | 10KB canonical impl |
| `limited-rag-answer.ts` | KEEP | Active (`rag:limited:answer` in package.json), task-verified H-T-057 |
| `limited-rag-eval.ts` | KEEP | Active (`rag:limited:eval` in package.json), task-verified H-T-056 |
| `hybrid-test-matrix.ts` | KEEP | Active (`hermes:matrix` in package.json), 18-question governance test |
| `matrix-run.ts` | KEEP | 12-scenario orchestrator integration test (no package.json entry but useful) |

### Batch 3 — Ownership consolidation — DONE (review only)

All items reviewed. Zero changes needed — architecture already clean.

| Item | Verdict | Reason |
|------|---------|--------|
| `executor-job-persistence.ts` | KEEP | Split module, re-exported via barrel (`executor-persistence.ts`) — correct pattern |
| Executor routes merge | SKIP | `executor-routes.ts` (read) + `executor-pool-routes.ts` (write+imports read) — clean separation |
| Dashboard legacy route | DEFERRED | `/dashboard-legacy` in `dashboard-routes.ts:75` — wait for dashboard v2 confirmed |

**Architecture verified:**
```
executor-persistence.ts (barrel re-export)
├── executor-persistence-internal.ts (pool, types)
├── executor-job-persistence.ts (job CRUD)
├── artifact-lifecycle.ts
├── artifact-query.ts
└── artifact-retention.ts

executor-pool-routes.ts (write routes)
└── imports executor-routes.ts (read routes)
```

### Batch 4 — PM decisions

#### 4.1 — `projects/` bootstrap script — PENDING
Create `scripts/project-bootstrap.ts` to generate minimal structure for fresh clones.

#### 4.2 — Source path rename — DEFERRED
`architecture/scripts/hermes/` rename deferred indefinitely. File cleanup more important.

#### 4.3 — `legacy-smartpos/` + stubs — DONE (deleted)

**Investigation:** Zero runtime imports. package.json had 10 broken script entries pointing to moved files.

| Deleted | Count | Reason |
|---------|-------|--------|
| `legacy-smartpos/` folder | 13 files | Zero imports, broken package.json refs |
| `projector.stub.ts` | 1 file | Only used by deleted legacy script |
| `noise-filter.stub.ts` | 1 file | Zero imports |
| package.json broken scripts | 10 entries | Pointed to non-existent paths |

#### 4.4 — Dashboard legacy route — PENDING
Remove `/dashboard-legacy` route. Svelte dashboard is primary now.

---

## PM Decisions — Resolved

| # | Question | Decision | Applied |
|---|----------|----------|---------|
| 1 | Delete `framework/` or archive? | Delete | Batch 1 |
| 2 | Delete `tmp/` or keep? | Delete | Batch 1 |
| 3 | Infra files at root or `infra/`? | Move to `infra/` | Batch 1 |
| 4 | Executor route merge? | Skip (different logic) | — |
| 5 | `legacy-smartpos/` + stubs? | Skip for now | — |
| 6 | `projects/` handling? | Gitignore only (untrack, keep on disk) | Batch 1 |

## PM Decisions — Still Open

1. `projects/` long-term retention policy (currently gitignored).
2. Source path rename (`architecture/scripts/hermes/` → shorter path).
3. Dashboard legacy route removal timing.
4. `legacy-smartpos/` + stubs — revisit later or permanent skip?
