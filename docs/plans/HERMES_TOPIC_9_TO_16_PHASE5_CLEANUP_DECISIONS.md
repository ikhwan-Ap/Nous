# Hermes Topic 9-16 Phase 5 Cleanup Decisions

Status: PM-gated cleanup plan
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

| Path | Category | Risk | Recommendation | Notes |
|------|----------|------|----------------|-------|
| `projects/` | runtime_data | medium | PM decision | Contains curated project evidence + runtime reports; needs registry check before move/delete |
| `tmp/` | probe_artifacts | low | delete_candidate | Tracked probe/result JSON/SH; verify no test/script deps first |
| `framework/` | legacy | low | archive | BMAD compatibility docs/scripts; unlikely active |
| `tools/myst-network-fix.bat` | one-off | low | delete_candidate | Obsolete utility |
| `Dockerfile` | infra | low | keep or move to `infra/` | Only if PM wants consolidation |
| `docker-compose.nextchat.yml` | infra | low | keep or move to `infra/` | Only if PM wants consolidation |
| `scripts/security-audit.ts` | tooling | low | verify vs `architecture/scripts/hermes/security-audit.ts` duplicate | May be dead duplicate |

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

### Batch 1 — Safe (no runtime impact)

- Archive `framework/` (git mv to `archive/framework/` or delete).
- Delete `tools/myst-network-fix.bat`.
- Archive `architecture/scripts/hermes/legacy-smartpos/`.
- Delete stubs: `projector.stub.ts`, `noise-filter.stub.ts`.
- Archive migration scripts: `metadata-scaffold.ts`, `metadata-seed.ts`, `registry-db-seed.ts`, `hermes-v2-assistant-migrate.ts`.

### Batch 2 — Verify then clean

- Verify `tmp/` has no test/script deps → delete contents or whole folder.
- Verify `scripts/security-audit.ts` vs `architecture/scripts/hermes/security-audit.ts` → remove duplicate.
- Verify `limited-rag-answer.ts`, `limited-rag-eval.ts`, `matrix-run.ts`, `hybrid-test-matrix.ts` → keep as tooling or archive.

### Batch 3 — Ownership consolidation

- Merge `routes/executor-routes.ts` into `routes/executor-pool-routes.ts`.
- Audit `lib/executor-job-persistence.ts` callers → merge into `lib/executor-persistence.ts` if safe.
- Remove `/dashboard-legacy*` route when dashboard v2 confirmed.

### Batch 4 — PM decision required

- `projects/` — keep / move / archive?
- `Dockerfile` + `docker-compose.nextchat.yml` — keep / move to `infra/`?
- Source path rename — proceed or defer indefinitely?

---

## PM Decisions Still Needed

1. Delete `framework/` or archive to `archive/`?
2. Delete `tmp/` contents or keep as reference?
3. Keep infra files at root or consolidate under `infra/`?
4. Proceed with executor route merge?
5. Proceed with `legacy-smartpos/` + stubs deletion?
6. What to do with `projects/` — registry-based retention or manual PM review?
