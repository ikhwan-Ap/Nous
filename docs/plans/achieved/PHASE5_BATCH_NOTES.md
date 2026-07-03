# Phase 5 Batch Notes

Catatan per-batch untuk hal-hal yang perlu di-follow-up, risiko, dan keputusan kecil yang belum masuk plan utama.

---

## Batch 1 — Completed (2026-07-02)

### Deleted

| Path | Files | Reason |
|------|-------|--------|
| `framework/` | 11 | BMAD legacy compat docs/scripts — unused, initial commit artifact |
| `tmp/` | 75 | Manual dev testing artifacts (executor/advisor probe JSONs) — accidentally committed |
| `tools/myst-network-fix.bat` | 1 | Obsolete one-off utility |

### Moved

| From | To | Reason |
|------|-----|--------|
| `Dockerfile` | `infra/Dockerfile` | Infra consolidation |
| `docker-compose.nextchat.yml` | `infra/docker-compose.nextchat.yml` | Infra consolidation |

### Untracked (gitignored, stays on disk)

| Path | Files | Reason |
|------|-------|--------|
| `projects/` | 144 | Runtime data — actively used by code at runtime |

### Dependency check: `projects/`

`projects/` is NOT tracked in git anymore but **must exist on disk** for runtime.

**Who reads:**
- `lib/utils.ts` → `readMemory()` — graceful fallback ("not found" string)
- `lib/coverage.ts` → business_flow_briefs, clean_summaries
- `lib/metadata-source.ts` → metadata_scaffold_report.json
- `lib/brief-curated.ts` → phase3_curated_answer_samples.md
- `mcp/tool-handlers.ts` → resolves project dir
- `lib/graphify.ts` → .graphify/, graphify-out/

**Who writes:**
- `metadata-scaffold.ts`, `registry-build.ts`, `task-index-build.ts` (manual tooling)
- `project-import-routes.ts` (API import)
- `lib/graphify.ts` (on graphify import)

**Fresh clone behavior:** `projects/` folder empty → Hermes runs but "blind" (no project evidence, empty RAG). No crash — `readMemory()` returns graceful fallback.

**Follow-up needed:** Create `scripts/project-bootstrap.ts` that generates minimal structure. Deferred — not blocking.

### Dependency check: `tmp/`, `framework/`, `tools/`

Zero code references. Only mentioned in docs/plans. Safe delete confirmed.

### Root cause: why `tmp/` had 75 files

All from initial commit (`3f3d9fb`). Manual dev testing during executor/advisor development — probe JSONs, button-batch tests, executor smoke results. Should have been gitignored from day 1.

**Prevention:** `tmp/` now in `.gitignore`.

---

## Batch 2 — Completed (2026-07-02)

### Verification results

All candidates verified — **zero deletions**. All are active tooling.

| Script | In package.json? | Evidence | Verdict |
|--------|-----------------|----------|---------|
| `scripts/security-audit.ts` | — | 5-line wrapper that imports canonical impl | KEEP (wrapper pattern, not duplicate) |
| `architecture/.../security-audit.ts` | — | 10KB canonical implementation (secret scanning, env audit) | KEEP (canonical) |
| `limited-rag-answer.ts` | YES (`rag:limited:answer`) | Task H-T-057 verified, PROGRESS_MAP reference | KEEP |
| `limited-rag-eval.ts` | YES (`rag:limited:eval`) | Task H-T-056 verified | KEEP |
| `hybrid-test-matrix.ts` | YES (`hermes:matrix`) | 18-question governance routing test matrix | KEEP |
| `matrix-run.ts` | NO | 12-scenario orchestrator integration test (awareness/routing) | KEEP (useful regression tool) |

### Notes
- `scripts/security-audit.ts` was suspected as duplicate but is actually a convenience entrypoint (5 lines importing from canonical).
- `matrix-run.ts` has no package.json entry — consider adding `"hermes:matrix-run"` later if needed. Not blocking.

---

## Batch 3 — Completed (2026-07-02)

### Ownership consolidation review

All items reviewed — **zero changes needed**. Architecture already clean.

| Item | Status | Verdict |
|------|--------|---------|
| `executor-job-persistence.ts` | Split module via barrel | KEEP — correct pattern, all callers import from barrel |
| Executor routes merge | Clean read/write separation | SKIP — PM decision, not urgent |
| Dashboard legacy route | `/dashboard-legacy` serves same HTML | DEFERRED — needs dashboard v2 confirmed |

### Architecture verification

**Executor persistence (split modules):**
```
executor-persistence.ts (barrel)
├── executor-persistence-internal.ts (pool, types, helpers)
├── executor-job-persistence.ts (job CRUD: queued/running/finished/failed)
├── artifact-lifecycle.ts (promote/expire/backup)
├── artifact-query.ts (list/detail)
└── artifact-retention.ts (batch expire/purge)
```
All 7 callers import from barrel, not directly from split modules. Correct.

**Executor routes (read/write split):**
```
executor-pool-routes.ts (write: POST /api/executor-pool/run)
└── imports executor-routes.ts (read: GET /api/executor-pool/jobs/*)
```
Clean separation. Merge would add complexity without benefit.

---

## Batch 4 — PM Decisions (2026-07-02)

### 4.1 — `projects/` bootstrap script — DONE
**Decision:** Create `scripts/project-bootstrap.ts`

**Created:** `scripts/project-bootstrap.ts`

**Usage:**
```bash
npm run project:bootstrap              # bootstrap default slug (my-monorepo)
npm run project:bootstrap -- my-app    # bootstrap custom slug
```

**Generated structure:**
```
projects/
├── <slug>/
│   ├── PROJECT_CONTEXT.md           # template with overview/stack/domains
│   ├── business_flow_briefs/
│   │   └── .gitkeep
│   └── md_validation/
│       └── clean_summaries/
│           └── .gitkeep
└── _hermes/                         # hermes self-project (auto-created)
    ├── PROJECT_CONTEXT.md
    └── business_flow_briefs/
        └── .gitkeep
```

**Fresh clone workflow:**
1. `git clone <repo>`
2. `npm install`
3. `npm run project:bootstrap`
4. Populate `business_flow_briefs/` and `md_validation/clean_summaries/` with curated evidence

### 4.2 — Source path rename
**Decision:** DEFERRED indefinitely
**Reason:** File cleanup more important, avoid churn

### 4.3 — `legacy-smartpos/` + stubs investigation — DONE

**Investigation results:**

| Path | Imported by | package.json | Verdict |
|------|-------------|--------------|---------|
| `legacy-smartpos/` (13 files) | Nothing — zero imports | YES but **broken paths** | DELETE |
| `projector.stub.ts` | Only `legacy-smartpos/phase2-event-dry-run.ts` | — | DELETE |
| `noise-filter.stub.ts` | Nothing | — | DELETE |

**Root cause:** Files were moved to `legacy-smartpos/` folder but package.json scripts never updated → all 10 script entries point to non-existent paths.

**Deleted files (15 total):**
- `architecture/scripts/hermes/legacy-smartpos/batch2-companion-build.ts`
- `architecture/scripts/hermes/legacy-smartpos/batch2-final-merge.ts`
- `architecture/scripts/hermes/legacy-smartpos/batch2-restricted-triage.ts`
- `architecture/scripts/hermes/legacy-smartpos/phase2-db-validate.ts`
- `architecture/scripts/hermes/legacy-smartpos/phase2-event-dry-run.ts`
- `architecture/scripts/hermes/legacy-smartpos/phase2-sql-dry-run.ts`
- `architecture/scripts/hermes/legacy-smartpos/phase2c-context-trial.ts`
- `architecture/scripts/hermes/legacy-smartpos/phase3-curated-answer-eval.ts`
- `architecture/scripts/hermes/legacy-smartpos/phase3-curated-answer.ts`
- `architecture/scripts/hermes/legacy-smartpos/phase3-curated-rag-eval.ts`
- `architecture/scripts/hermes/legacy-smartpos/phase4-runtime-dry-run.ts`
- `architecture/scripts/hermes/legacy-smartpos/raw-rag-batch1.ts`
- `architecture/scripts/hermes/legacy-smartpos/raw-sample-inject.ts`
- `architecture/scripts/hermes/projector.stub.ts`
- `architecture/scripts/hermes/noise-filter.stub.ts`

**Removed package.json scripts (10 entries):**
- `raw:sample:inject`
- `phase2:dry-run`
- `phase2:sql:dry-run`
- `phase2:db:validate`
- `phase2c:context:trial`
- `phase3:curated:eval`
- `phase3:curated:answer`
- `phase3:curated:answer:eval`
- `phase4:runtime:dry-run`
- `rag:raw:batch1`

### 4.4 — Dashboard legacy route removal — DONE
**Decision:** Remove `/dashboard-legacy` route (Svelte dashboard is primary now)

**Removed from:** `routes/dashboard-routes.ts:75`

**Before:**
```ts
path === '/dashboard-legacy' || path === '/dashboard-legacy/' || path === '/dashboard-legacy.html'
```

**After:** Removed — only `/dashboard`, `/dashboard.html`, `/dashboard/` remain.

**Reason:** Svelte dashboard (`/` root) is now primary. Old analytics dashboard at `/dashboard` still available. Legacy alias no longer needed.
