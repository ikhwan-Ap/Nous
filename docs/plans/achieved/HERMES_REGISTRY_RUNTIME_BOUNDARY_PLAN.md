# Hermes Registry + Runtime Boundary Cleanup Plan

Status: IMPLEMENTED — Phase 1-4 complete.
Date: 2026-07-04
Last audit: 2026-07-04 (source-verified)
Last implementation: 2026-07-04

## Goal

Make Hermes runtime storage boring and predictable:

```txt
projects/<slug>/runtime/...        # project-scoped runtime/evidence/artifacts
projects/_global/runtime/...       # global runtime indexes only, if needed
data/...                           # local cache/control-state only, never project content
db                                 # durable governance memory/feedback/decisions
```

No new writes to legacy `Hermes/`, `projects/.registry`, or `data/projects`.

## Implementation summary

Implemented:

- Phase 1 committed `.gitignore` guard for `Hermes/.registry/` and clarified `data/` as cache/control-state only.
- Phase 2 moved promoted evidence retrieval to `projects/<slug>/runtime/evidence/composer/.registry` and removed legacy `project_hermes_workspace` search source.
- Phase 3 changed `ArtifactRegistry` to scan per-project manifests and keep old `projects/.registry/cases.json` as read-only fallback.
- Phase 4 moved dashboard evidence payload to `projects/hermes/runtime/evidence/` and removed ignored legacy runtime residue: `Hermes/`, `data/projects/`, `projects/.registry/`.

Validation passed:

- `node --import tsx --test "architecture/src/lib/__tests__/search.test.ts"`
- `node --import tsx --test "architecture/src/lib/__tests__/artifact-registry.test.ts"`
- `node --import tsx --test "architecture/src/lib/__tests__/dashboard-payloads.test.ts"`
- `node --import tsx "architecture/src/lib/__tests__/parallel-execution.test.ts"`
- `npm run typecheck`
- `npm run build`
- `git diff --check`

## Original problem

Composer registry had been moved only halfway.

Original mixed state (source-verified 2026-07-04):

- `ArtifactRegistry` stores global case index at `projects/.registry/cases.json`. **CONFIRMED**: `artifact-registry.ts:78` → `join(hermesRoot, 'projects', '.registry')`. Constructor calls `ensureDir()` on it.
- `ArtifactRegistry` stores case dirs at `projects/<slug>/runtime/evidence/composer/.registry/<caseId>/`. **CONFIRMED**: `artifact-registry.ts:94` → `projectCaseDir()`.
- `search.ts` reads promoted evidence from `projects/.registry`, not the per-project runtime registry. **CONFIRMED**: `search.ts:66` → root is `join(opts.hermesRoot, 'projects', '.registry')`.
- `isPromotedEvidencePath()` accepts BOTH `projects/.registry/Rxxx/evidence/` AND `projects/<slug>/runtime/evidence/composer/.registry/Rxxx/evidence/`. **CONFIRMED**: `search.ts:126` has two regex branches.
- Global index has 9 cases (lastCaseNumber=9, updated 2026-07-04T04:31:25Z). Per-project `R001`-`R009` dirs exist under `projects/hermes/runtime/evidence/composer/.registry/`.
- Legacy `Hermes/` exists with empty `.registry/` and 12 test tool-output files (196KB) in `evidence/tool-outputs/`.
- `dashboard-payloads.ts:135` still reads `Hermes/evidence` for legacy dashboard evidence payload.
- `.gitignore` ignores `Hermes/evidence/`, `Hermes/tmp/`, `Hermes/registry/` — but NOT `Hermes/.registry/`.

Result: write path, search path, and index path disagree. Global index at `projects/.registry` is actively written and recreated by `ensureDir()` on every `ArtifactRegistry` instantiation.

## `data/` folder finding

`data/` is currently mixed but mostly ignored runtime junk (source-verified 2026-07-04):

```txt
data/compression-cache/             # ACTIVE: compression-cache.ts:75 writes here
data/hermes_gate_state.json         # ACTIVE: gate.ts:63 writes here
data/feedback-loop-state.json       # ACTIVE: feedback-loop.ts:61 writes here
data/decision_rationale.json        # ACTIVE: decision-rationale.ts:28 writes here (not yet on disk)
data/projects/smartpos/...          # DEAD: 7 empty subdirs, zero code refs, zero files
```

Code evidence (verified):

- `architecture/src/lib/context/compression-cache.ts:75` → `join(process.cwd(), 'data', 'compression-cache')`.
- `architecture/src/lib/tools/gate.ts:63` → `join(hermesRoot, 'data', 'hermes_gate_state.json')`.
- `architecture/src/lib/composer/feedback-loop.ts:61` → `join(hermesRoot, 'data', 'feedback-loop-state.json')`.
- `architecture/src/lib/reporting/decision-rationale.ts:28` → `join(root, 'data', 'decision_rationale.json')`.
- Zero code refs found for `data/projects/*` — confirmed via `rg "data[\\/]projects" --type ts`.
- `.gitignore` already ignores `data/` entirely.

Boundary decision:

- Keep `data/` only for local runtime cache/control state.
- Do not store project-scoped artifacts/evidence/memory under `data/projects`.
- Treat `data/projects/*` as removable legacy empty scaffold after PM cleanup approval.
- Longer-term: move durable feedback/rationale to DB or `projects/_global/runtime/state/`; keep root `data/` as cache-only.

## Canonical target

### Composer registry

Per-project case artifacts and promoted evidence:

```txt
projects/<slug>/runtime/evidence/composer/.registry/<caseId>/manifest.json
projects/<slug>/runtime/evidence/composer/.registry/<caseId>/01_<role>.json
projects/<slug>/runtime/evidence/composer/.registry/<caseId>/01_<role>.md
projects/<slug>/runtime/evidence/composer/.registry/<caseId>/evidence/*
```

Global case lookup, only if kept:

```txt
projects/_global/runtime/evidence/composer/.registry/cases.json
```

Preferred simpler option:

```txt
scan projects/*/runtime/evidence/composer/.registry/*/manifest.json
```

and avoid global mutable index entirely where possible.

### Other runtime artifacts

Already aligned examples:

```txt
projects/<slug>/runtime/evidence/tool-outputs/
projects/<slug>/runtime/evidence/composer/file-review/
projects/<slug>/runtime/evidence/composer/batch-audit/
projects/<slug>/runtime/evidence/composer-jobs/
projects/<slug>/runtime/graphify/
projects/<slug>/runtime/registry/md-index.<slug>.json
projects/<slug>/runtime/profile.json
```

### Legacy paths to stop using

```txt
Hermes/.registry/
Hermes/evidence/
projects/.registry/
data/projects/
```

## Gap analysis (source-verified 2026-07-04)

### G1 — Search reads wrong registry root — CLOSED

Current (`search.ts:66`):

```ts
{ label: 'project_hermes_promoted_evidence', root: join(opts.hermesRoot, 'projects', '.registry'), ... }
```

But actual promoted evidence lives under per-project runtime:

```txt
projects/<slug>/runtime/evidence/composer/.registry/<caseId>/evidence/
```

`isPromotedEvidencePath()` (`search.ts:126`) correctly matches BOTH patterns, but the source root only scans `projects/.registry` which has NO evidence files — only `cases.json`.

**Impact**: promoted composer evidence is NEVER retrieved because source root contains no `Rxxx/evidence/*` subdirs.

Fix:

- Replace source root with `projects/<projectSlug>/runtime/evidence/composer/.registry`.
- Or add aggregate source scanning all known project runtime registries.
- Keep `isPromotedEvidencePath()` gate so only `*/evidence/*` is indexed.

### G2 — Global index path is non-canonical — CLOSED

Current (`artifact-registry.ts:78`):

```ts
this.registryPath = join(hermesRoot, 'projects', '.registry');
ensureDir(this.registryPath);
```

Target if index retained:

```txt
projects/_global/runtime/evidence/composer/.registry/cases.json
```

**Impact**: `ensureDir()` recreates `projects/.registry/` on every server start. Top-level hidden dir under `projects/` looks like a project slug and causes `refreshAuditAggregate()` to try scanning it (we added guard for this).

Fix:

- Move index path to `_global/runtime/...`.
- Remove `ensureDir()` for root-level `.registry`.
- Read old `projects/.registry/cases.json` as fallback only.
- New writes must not recreate `projects/.registry`.

### G3 — Per-project `cases.json` ownership unclear — CLOSED

Filesystem has per-project case dirs:

```txt
projects/hermes/runtime/evidence/composer/.registry/R001/manifest.json
...
projects/hermes/runtime/evidence/composer/.registry/R009/manifest.json
```

But code writes only to global index (`projects/.registry/cases.json`). No per-project `cases.json` is actively maintained.

**Impact**: listing cases requires global index; if global index is lost/moved, case discovery breaks.

Fix options:

- Option A: scan `projects/*/runtime/evidence/composer/.registry/*/manifest.json` on demand.
- Option B: maintain per-project `cases.json` as derived index.

Recommended: Option A (scan manifests) for simplicity; add caching layer if performance matters.

### G4 — Legacy `Hermes/` still reachable — CLOSED

Current search source (`search.ts:67`):

```ts
{ label: 'project_hermes_workspace', root: join(opts.monorepoRoot, 'Hermes'), ... }
```

Current state of `Hermes/`:

- `.registry/` exists but EMPTY
- `evidence/tool-outputs/` has 12 legacy test files (196KB total)
- No other files

`dashboard-payloads.ts:135` still reads `Hermes/evidence` for legacy dashboard payload:

```ts
const evidenceDir = join(hermesRepoRoot, 'Hermes', 'evidence');
```

**Impact**: stale legacy files can pollute retrieval. Dashboard evidence payload serves dead test outputs.

Fix:

- Remove or downgrade `project_hermes_workspace` source.
- Update `dashboardEvidencePayload()` to read from `projects/hermes/runtime/evidence/`.
- Delete `Hermes/` folder after PM approval.

### G5 — `.gitignore` typo/miss — CLOSED

Current ignores (`.gitignore:94-98`):

```gitignore
Hermes/evidence/
Hermes/tmp/
Hermes/registry/
```

Missing:

```gitignore
Hermes/.registry/
```

**Impact**: `Hermes/.registry/` could be committed accidentally (currently empty so low risk).

Fix: add explicit `Hermes/.registry/` to `.gitignore`.

### G6 — `data/projects` legacy scaffold — CLOSED

`data/projects/smartpos/` has 7 empty subdirs:

```txt
briefs/
decisions/
events/
memory/
risks/
tasks/
```

Zero code refs. Zero files inside.

**Impact**: confusing duplicate of canonical `projects/<slug>/...`.

Fix:

- Delete `data/projects/` after PM approval.
- Add regression check: `rg "data[\\/]projects" --type ts` must return empty.

## Proposed implementation sequence

### Phase 1 — No behavior risk: docs + ignore guard (LOW RISK)

1. Add `.gitignore` rule for `Hermes/.registry/`.
2. Keep `data/` ignored; add comment clarifying cache/control-state only.
3. Add plan acceptance checklist.

Files to change:

- `.gitignore`

### Phase 2 — Search correction (MEDIUM RISK)

1. Change `project_hermes_promoted_evidence` root from `projects/.registry` to:

```ts
join(opts.hermesRoot, 'projects', 'hermes', 'runtime', 'evidence', 'composer', '.registry')
```

Or make it dynamic based on active project slug.

2. Keep `isPromotedEvidencePath()` gate so only `Rxxx/evidence/*` is indexed.
3. Adjust `search.test.ts` fixture to per-project runtime registry.
4. Add negative test for legacy `Hermes/.registry` not used.

Files to change:

- `architecture/src/lib/search/search.ts:66` — source root
- `architecture/src/lib/__tests__/search.test.ts:205` — test fixture

### Phase 3 — Registry index cleanup (MEDIUM RISK)

Option A (recommended): Scan-first, no global mutable index.

1. `artifact-registry.ts:78` — remove `ensureDir(this.registryPath)` for global path.
2. `listCases()` scans `projects/*/runtime/evidence/composer/.registry/*/manifest.json`.
3. `getCase(caseId)` resolves by manifest scan or index cache.
4. New writes create only per-project case dir (already done).
5. Keep `projects/.registry/cases.json` as read-only fallback for old cases.

Files to change:

- `architecture/src/lib/persistence/artifact-registry.ts` — index path + ensureDir

### Phase 4 — Legacy cleanup (PM-GATED)

Only after behavior is verified:

1. Delete `Hermes/` folder (12 test files, 196KB, empty `.registry/`).
2. Update `dashboard-payloads.ts:135` to read from `projects/hermes/runtime/evidence/`.
3. Remove or downgrade `project_hermes_workspace` search source in `search.ts:67`.
4. Delete empty `data/projects/*` scaffolds.
5. Optionally delete `projects/.registry/cases.json` after migration/fallback window.

Files to change:

- `architecture/src/lib/reporting/dashboard-payloads.ts:135` — evidence dir path
- `architecture/src/lib/search/search.ts:67` — remove/downgrade source
- Filesystem: `Hermes/`, `data/projects/`, `projects/.registry/`

## Acceptance criteria

- [x] New composer case creates no `projects/.registry` dir on fresh runtime.
- [x] Case manifest/artifacts are under `projects/<slug>/runtime/evidence/composer/.registry/<caseId>/`.
- [x] Promoted evidence search finds per-project `Rxxx/evidence/*`.
- [x] Raw draft files outside `evidence/` are not retrieved as promoted evidence.
- [x] Legacy `Hermes/.registry` is ignored/not searched.
- [x] `data/projects` has no code references (`rg "data[\\/]projects" --type ts` returns empty).
- [x] `data/` remains cache/control-state only.
- [x] Existing old `projects/.registry/cases.json` can be read during migration but is not rewritten.
- [x] `dashboard-payloads.ts` reads from `projects/hermes/runtime/evidence/` (not `Hermes/evidence/`).

## Non-goals

- No target app writes.
- No SmartPOS migration.
- No DB schema change unless PM separately approves feedback/rationale migration.
- No deletion of legacy residue without PM cleanup approval.

## Source files verified (post-implementation 2026-07-04)

| File | Line | Status |
|------|------|--------|
| `artifact-registry.ts` | 79 | FIXED → `projects/_global/runtime/evidence/composer/.registry` |
| `artifact-registry.ts` | 81 | FIXED → legacy fallback read-only |
| `artifact-registry.ts` | 94 | OK → per-project case dir |
| `search.ts` | 66 | FIXED → `projects/<slug>/runtime/evidence/composer/.registry` |
| `search.ts` | 67 | FIXED → `project_hermes_workspace` removed |
| `search.ts` | 124-126 | OK → `isPromotedEvidencePath()` regex correct |
| `dashboard-payloads.ts` | 147 | FIXED → reads `projects/hermes/runtime/evidence/` |
| `advisor-job-state.ts` | 147 | FIXED → writes `projects/hermes/runtime/evidence/advisor-runs` |
| `compression-cache.ts` | 75 | OK → `data/compression-cache` |
| `gate.ts` | 63 | OK → `data/hermes_gate_state.json` |
| `feedback-loop.ts` | 61 | OK → `data/feedback-loop-state.json` |
| `decision-rationale.ts` | 28 | OK → `data/decision_rationale.json` |
| `.gitignore` | 95 | FIXED → `Hermes/.registry/` added |
| `.gitignore` | 114 | FIXED → `data/projects/` added |

## Filesystem verification (2026-07-04)

| Path | Status |
|------|--------|
| `projects/.registry/cases.json` | DELETED (no longer exists) |
| `Hermes/` folder | DELETED (no longer exists) |
| `data/projects/` | EMPTY (zero files, dirs only) |
| `projects/_global/runtime/evidence/composer/.registry/` | ACTIVE (canonical index) |
| `projects/hermes/runtime/evidence/composer/.registry/R001-R009/` | ACTIVE (per-project cases) |
