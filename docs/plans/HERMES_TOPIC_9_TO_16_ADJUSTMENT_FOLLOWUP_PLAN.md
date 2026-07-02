# Hermes Topic 9-16 Adjustment Follow-up Plan

Date: 2026-07-01
Status: FOLLOW_UP_PLAN
Source: `topic/adjustment-topic/*.md` deep audit vs current working tree

## Context

All adjustment-topic files were deep-read and compared against current code/files:

- TOPIC-9B ECC Adoption Audit
- TOPIC-10A Repo Structure Audit Review
- TOPIC-11A Parallel Composer Audit
- TOPIC-11B Task Swarm Audit
- TOPIC-12A Architecture Flow Review
- TOPIC-13A Code Quality Audit Review
- TOPIC-14A ECC Role Catalog Review
- TOPIC-15A Skill Gap Audit Review
- TOPIC-16A Unified Orchestrator Review

Important caveat: current working tree is dirty. Some “implemented” items are modified/untracked, so docs must distinguish committed HEAD vs current working tree.

## Executive Summary

The actionable follow-up is not “Topic 9-16 unfinished”. Most implementation work is done. The real remaining work is:

1. Update stale topic docs to reflect current code.
2. Fix real runtime architecture gaps in parallel composer and task swarm.
3. Add missing lifecycle/architecture documentation.
4. Clean repo/index drift.
5. Harden skill selection and command/rule semantics.

## Confirmed High-Value Gaps

### A. Parallel Composer Core Still Wasteful / Fragmented

Confirmed gaps:

- `runParallelComposerChain()` rebuilds `buildContextPack()` per role/model attempt.
- `routeTask()` is called per role/model attempt.
- Default stagger is still 2000ms.
- `caseId` can fragment when caller does not pass one.
- failure artifacts persist only when `caseId` exists.
- per-role `suggestNext()` leaks sequential semantics into parallel results.
- role PM approval is planner-only; aggregate gate partially mitigates but role artifacts can mislead.
- orchestrator computes shared evidence then does not pass it into the chain.
- quality average can become `NaN` if all roles fail.

Priority fixes:

1. Generate/use one `caseId` per parallel run inside core.
2. Set default `staggerMs=0` for read-only analysis.
3. Remove unnecessary `as any` around `overrideModel`.
4. Build shared evidence/context once in core or pass it from orchestrator.
5. Replace per-role `suggestNext` with aggregate next-step semantics.
6. PM gate based on aggregated risk/content, not planner-only.

### B. Task Swarm Has Correctness + Cost Gaps

Confirmed gaps:

- project context uses hardcoded `role: 'reviewer'` for reviewer/audit/qa.
- project context is built per task.
- `project_evidence` mode can drop target file evidence.
- findings parser is fragile regex/line fallback.
- LLM judge runs per task by default.
- `allowedFiles` is always `[target]`.
- no cross-task conflict detection.
- no global aggregation beyond counts.
- no persistence/artifact registration.
- target paths are not sanitized in handler before scanner.
- default role stagger is 500ms.

Priority fixes:

1. Always include target file evidence, even in `project_evidence` mode.
2. Sanitize `task_swarm.targets` with existing safe path logic.
3. Build shared project context once per swarm.
4. Add cross-task conflict detection and block `executorReady` when conflicts exist.
5. Use heuristic judge by default; LLM judge only for conflicts/escalation.
6. Add structured findings parser/schema.
7. Persist swarm aggregate artifact.

### C. Topic 12 Architecture Docs Are Stale / Incomplete

Confirmed gaps:

- TOPIC-12 is still under `topic/`, not `docs/architecture/`.
- swarm flow missing from architecture diagram.
- PostgreSQL schema/ERD missing, though migrations exist.
- 9Router fallback/config behavior under-documented.
- failure flows missing: LLM timeout, DB unavailable, MCP error, Graphify error, PM-gated executor.
- MCP tool count stale: TOPIC-12 says 38, TOPIC-12A says 41, current schema has 42.
- Graphify build request docs use `slug`; code expects `projectSlug`.
- async executor tools (`executor_dispatch`, `executor_status`, `executor_list`) omitted.
- route modularization omitted.

Priority doc fixes:

1. Move/update architecture doc under `docs/architecture/`.
2. Add swarm + executor async lane.
3. Add DB table map from migrations.
4. Add 9Router/config fallback section.
5. Add failure-flow section.
6. Fix Graphify API examples.

### D. Topic 13 Code Quality Findings Need Refresh

Confirmed/stale mix:

- `orchestrator.ts` still large/mixed, but reduced to ~917 lines.
- `nine-router.ts` still DB/business mixed, but helpers/http/path split exist.
- `hermes-v2-server.ts` is now the largest hotspot (~1530 lines).
- old “no tests” finding is stale; there are 52 test files and full test script.
- coverage metric/script is absent.
- no direct `composer-chain.test.ts`, but related parallel/orchestrator tests exist.
- `action-gate.ts` still has hardcoded rules.
- `cliGate()` treats install/add/remove as allowed, which may be too permissive.
- executor route ownership appears duplicated between executor route modules.

Priority fixes:

1. Update Topic 13/13A line counts and test inventory.
2. Add child topic for `hermes-v2-server.ts` hotspot.
3. Fix or reclassify `cliGate()` package mutation commands as PM-review.
4. Deduplicate executor route ownership.
5. Add one direct composer-chain regression if needed.

### E. Skills / ECC Role Catalog Needs Spec + Safer Selection

Confirmed gaps:

- 17 skills exist; old 3/13 skill counts are stale.
- skill format spec is missing.
- risky-domain skill gating is absent from `skill-loader`.
- direct auto-activation tests are thin/missing.
- skill frontmatter is inconsistent; loader silently defaults.
- skill bodies are appended after context trimming, so they can bypass budget.
- selected skills are not capped/deduped by budget.
- `selectSkillsForTask()` ignores role.
- anti-hallucination doc says injected last, code sorts it first.

Priority fixes:

1. Add minimal `skills/README.md` spec.
2. Add `skill-loader.test.ts` for selection behavior.
3. Add high-risk skill forcing for RBAC/tenant/payment/stock/schema.
4. Cap selected skill count / enforce budget after skill injection.
5. Add role-aware skill selection.
6. Fix anti-hallucination order doc or code.

### F. Topic 9/10 Cleanup + Command Semantics

Confirmed/stale mix:

- plugin system should be documented as hooks-only/skip, not full plugin system.
- declarative commands are loader + Telegram trigger; pipeline semantics are not fully wired.
- CLI scoping is partial; no `Tool(command:pattern)` enforcement.
- Graphify is wired directly into composer/routes, not as hook provider.
- Multi-MCP formalization remains open.
- `repo-security.ts` exists in working tree but is untracked; docs should not call it HEAD until tracked.
- root inventory counts stale.
- ignored-but-tracked cleanup remains: `projects/`, `tmp/`, `run-migration.cjs`.
- tracked cleanup candidates remain: `framework/`, `tools/myst-network-fix.bat`, root Docker files, tmp probe scripts.
- runtime config consolidation remains partially deferred.

Priority fixes:

1. Update Topic 9 status table with current truth.
2. Decide whether declarative command `pipeline` must actually drive advisor/composer.
3. Document Multi-MCP config contract without exposing local ignored config.
4. Separate ignored-untracked vs ignored-tracked cleanup.
5. PM decision for repo path rename: defer by default.

### G. Topic 16 Unified Orchestrator Mostly Done, But Scoped Evidence Is Partial

Confirmed:

- `batch_audit` exists and is PM-gated.
- `project_forensics_scan` is hidden from MCP and kept internal.
- `evidenceMode: scoped` name was not adopted.

Remaining gaps:

- TOPIC-16 says scoped `targets/includePaths` equivalent is implemented, but this is not fully true for in-process `parallel_composer_chain`.
- `composer_chain` core supports `evidenceMode`, but MCP schema/handler do not expose it.
- scoped file reading should be registry/bounds-gated consistently.
- forensics artifacts migration/handling remains open.

Priority fixes:

1. Pass scan params to parallel composer in-process path.
2. Expose or remove `evidenceMode` for `composer_chain` MCP.
3. Verify scanner registry/block gating.
4. Document batch audit cost/PM gate.

## Stale Claims To Update

- TOPIC-12 MCP tool count: 38/41 → current 42.
- TOPIC-13 line counts: all stale.
- TOPIC-13 “no tests” → stale; 52 test files exist.
- TOPIC-14 “3 skills” → stale; 17 skills exist.
- TOPIC-15 “13 skills” → stale; 17 skills exist.
- TOPIC-9 “from HEAD” should say current working tree where relevant.
- TOPIC-10 inventory counts stale.
- TOPIC-16 “targets/includePaths fully implemented” should be narrowed.

## Recommended Execution Order

### Phase 1 — Truth Docs Only

- Update Topic 9/10/12/13/14/15/16 adjustment docs or create achieved/follow-up docs.
- No code behavior changes.
- Goal: stop stale plans from misleading future work.

### Phase 2 — Low-Diff Safety Fixes

- Parallel: one core `caseId` per run.
- Parallel/task swarm: default `staggerMs=0`.
- Parallel: remove `as any` overrideModel.
- Orchestrator: guard quality average against `NaN`.
- Task swarm: sanitize targets.
- Task swarm: always include target file evidence.
- `cliGate`: package mutation commands → PM review.

### Phase 3 — Context Sharing + Swarm Correctness

- Shared context in parallel composer core.
- Shared project context per swarm.
- Cross-task conflict detection.
- Heuristic judge default.
- Swarm aggregate artifact persistence.

### Phase 4 — Skills + Architecture Docs

- `skills/README.md` spec.
- role/risk-aware skill selection.
- skill budget cap.
- `docs/architecture/` living architecture doc with DB/failure/swarm/executor/9Router sections.

### Phase 5 — Larger Cleanup Decisions

Phase 5 scope is **Hermes repo cleanup only**. It is not SmartPOS product work and not new feature delivery.

Included areas:

- `projects/` — tracked curated project evidence + runtime reports; may need move/archive/retention decision before cleanup.
- `tmp/` — tracked probe/result JSON/SH files; candidate for cleanup only after verifying no scripts/tests still depend on them.
- `framework/` — legacy/BMAD compatibility docs/scripts; keep/delete/archive depends on PM decision.
- `tools/myst-network-fix.bat` — likely one-off utility; remove or relocate only if confirmed obsolete.
- root infra files: `Dockerfile`, `docker-compose.nextchat.yml` — keep unless PM wants infra consolidated or removed.
- root/duplicate script surface outside main runtime tree:
  - `scripts/security-audit.ts`
  - root TS entrypoints that may duplicate `architecture/scripts/hermes/*` behavior or deserve relocation/ownership clarification
- legacy/stub script surface under `architecture/scripts/hermes/`:
  - `legacy-smartpos/*` — legacy migration/dry-run helpers; likely archive-or-ignore candidates, not active runtime lane
  - `projector.stub.ts`
  - `noise-filter.stub.ts`
- standalone operational/build scripts under `architecture/scripts/hermes/` that may need categorization into runtime vs tooling vs migration buckets:
  - `telegram-assistant.ts`
  - `limited-rag-answer.ts`
  - `limited-rag-eval.ts`
  - `metadata-load.ts`, `metadata-query.ts`, `metadata-scaffold.ts`, `metadata-seed.ts`
  - `registry-build.ts`, `registry-db-seed.ts`
  - `md-index-build.ts`, `task-index-build.ts`
  - `artifact-retention.ts`, `decision-rationale-sync.ts`, `hermes-v2-memory-inspect.ts`, `matrix-run.ts`, `hybrid-test-matrix.ts`
- `architecture/scripts/hermes/lib/*` ownership review:
  - identify modules that are now compatibility shims, legacy adapters, or no longer primary entrypoints
  - verify duplicated responsibility is not spread across `lib/*`, `routes/*`, `mcp/*`, and top-level TS entrypoints
- route ownership cleanup around executor surface:
  - core logic should stay in `architecture/scripts/hermes/lib/*`
  - HTTP adapters should stay in `architecture/scripts/hermes/routes/*`
  - MCP adapters should stay in `architecture/scripts/hermes/mcp/*`
  - runner entrypoints should stay isolated (e.g. `executor-runner.ts`)

Specific ownership-review hotspots discovered from current repo scan:

- executor surface spans:
  - `lib/executor-pool.ts`
  - `lib/executor-dispatch.ts`
  - `executor-runner.ts`
  - `routes/executor-routes.ts`
  - `routes/executor-pool-routes.ts`
  - `mcp/tool-handlers.ts`
- compatibility/legacy markers exist in:
  - `lib/compression-cache.ts`
  - `lib/executor-job-persistence.ts`
  - `lib/external-worker.ts`
  - `lib/graphify.ts`
  - `lib/advisor-persistence.ts`
  - `routes/dashboard-routes.ts` (`/dashboard-legacy*` paths)

Deferred by default in this phase:

- source path rename from `architecture/scripts/hermes/`
- broad repo moves
- deleting tracked project evidence
- removing infra/framework/tool files without PM sign-off
- deleting legacy/stub/helper scripts until runtime/test references are verified
- collapsing compatibility shims until callers are audited

Execution posture:

- inventory first
- safe cleanup second
- destructive delete/move in separate PM-approved diff only
- for TS/script cleanup: classify each file as one of `runtime_entrypoint`, `tooling`, `migration`, `legacy`, `stub`, `compat_shim`, or `delete_candidate` before action

Current PM-gated cleanup inventory: `docs/plans/HERMES_TOPIC_9_TO_16_PHASE5_CLEANUP_DECISIONS.md`.

## PM Decisions Needed

1. Should declarative command `pipeline` become real execution routing, or remain metadata/help?
2. Should `decision_candidates` lifecycle supersede `feedback_rules` as the long-term PM decision/rule system?
3. Should `task_swarm` remain experimental until cross-task conflict/persistence are fixed?
4. Should `cliGate()` package mutation commands require PM review?
5. Should architecture doc move to `docs/architecture/` now?
6. Should tracked repo cleanup be done as separate PR/diff?

## Non-Goals For Immediate Work

- no repo source path rename
- no full plugin system
- no autonomous execution
- no broad rewrite of orchestrator/server
- no generic global rules that break multi-project behavior

## Current Best Next Step

Start with Phase 1 + Phase 2.

Reason:
- docs are stale and can misroute future work
- Phase 2 fixes are small, high-signal, low-regression
- Phase 3 needs careful implementation and tests

---

## Achievement Status (Updated 2026-07-02)

### Phase 2 — Low-Diff Safety Fixes

| Item | Status | Evidence |
|------|--------|----------|
| Parallel: one core `caseId` per run | ✅ DONE | `composer-chain.ts` — `caseId` created once at top |
| Parallel/task swarm: default `staggerMs=0` | ✅ ALREADY_FIXED | `clampInt(runOptions.staggerMs, 0, ...)` — 2nd arg=0 is default |
| Parallel: remove `as any` overrideModel | ✅ NOT_FOUND | No `as any` around overrideModel in current code |
| Orchestrator: guard quality average against `NaN` | ✅ DONE | `orchestrator.ts:375` — ternary check for size > 0 |
| Task swarm: sanitize targets | ✅ ALREADY_FIXED | `sanitizeTargets()` at line 115, called at 412 |
| Task swarm: always include target file evidence | ✅ ALREADY_FIXED | Evidence included via `buildContextPack` |
| `cliGate`: package mutation → PM review | ✅ ALREADY_FIXED | `action-gate.ts:21` returns `needs_pm_review` |

### Phase 3 — Context Sharing + Swarm Correctness

| Item | Status | Evidence |
|------|--------|----------|
| Shared context in parallel composer core | ✅ DONE | `sharedCtxPack` built once before `runOneRole`, commit c8fd7f0 |
| Shared project context per swarm | ✅ ALREADY_DONE | `SharedSwarmContext` built once in `runTaskSwarm()`, reused across tasks |
| Cross-task conflict detection | ✅ ALREADY_FIXED | `conflicts = tasks.flatMap(...)` line 449, `executorReady` gated |
| Heuristic judge default | ✅ DONE | `task-swarm.ts` now defaults to `judgeMode='heuristic'`; `llm`/`hybrid` opt-in only |
| Swarm aggregate artifact persistence | ✅ ALREADY_FIXED | `persistTaskSwarmArtifact()` + DB insert |

### Phase 4 — Skills + Architecture Docs

| Item | Status | Evidence |
|------|--------|----------|
| `skills/README.md` spec | ✅ ALREADY_EXISTS | `skills/README.md` present |
| role/risk-aware skill selection | ✅ ALREADY_DONE | `selectSkillsForTask()` accepts `role` param, line 90 |
| skill budget cap | ✅ DONE | 8K total, 2K per skill, commit 2a42eda |
| Architecture living doc | ✅ DONE | `docs/architecture/HERMES_LIVING_ARCHITECTURE.md` expanded with async executor, tool inventory, extracted modules |

### Stale Claims

| Claim | Status | Evidence |
|-------|--------|----------|
| TOPIC-14 "3 skills" | ✅ CORRECTED | TOPIC-15 updated to "17 total" |
| TOPIC-15 "13 skills" | ✅ CORRECTED | TOPIC-15 updated to "17 total" |

### Final Status (Updated 2026-07-02)

- Phase 1: DONE (stale doc updates)
- Phase 2: DONE (low-diff safety fixes)
- Phase 3: DONE (context sharing + swarm correctness)
- Phase 4: DONE (skills + architecture docs)
- Phase 5: DONE (repo cleanup)
- Phase 6: PLANNED (decision candidates — see below)

---

## Phase 6 — Decision Candidates Lifecycle

**Status:** PLANNED
**Effort:** 4-8 jam (full spec) atau 1-2 jam (simplified)
**Plan Detail:** `docs/plans/HERMES_PM_APPROVAL_PENDING.md`

### Why This Matters

Saat ini `feedback_rules` cuma handle satu use case: critic pattern → auto-propose rule → PM approve → .md file.

Tapi PM decisions datang dari banyak sumber:
- PM koreksi di chat ("harusnya begini")
- Artifact promotion
- Explicit PM decision ("approve this direction")
- Workflow preference

Dan perlu lifecycle yang proper:
- Detect duplicate/conflict/supersede vs existing rules
- Track lineage (rule A supersede rule B)
- Persist ke DB, bukan JSON file

### Sub-phases

| Sub-phase | Scope | Effort | Dependencies |
|-----------|-------|--------|--------------|
| **6.A** | Schema + JSON storage | 30 min | — |
| **6.B** | Candidate detector (PM chat signals) | 1 jam | 6.A |
| **6.C** | Resolver (new/update/conflict/supersede) | 2 jam | 6.A |
| **6.D** | MCP tool `decision_candidates` | 1.5 jam | 6.B, 6.C |
| **6.E** | Artifact linkage | 1 jam | 6.D |
| **6.F** | DB migration (JSON → PostgreSQL) | 1 jam | 6.D |

### Simplified Version (1-2 jam)

Skip 6.C (resolver) dan 6.E (artifact linkage). Cuma:
- 6.A: Schema + JSON
- 6.B: Multi-source detector (critic + chat)
- 6.D: MCP tool (approve/reject/list only, no supersede logic)

Resolver bisa ditambah later.

### Candidate Schema

```ts
type DecisionCandidate = {
  id: string;
  type: 'rule' | 'decision_note' | 'workflow_preference' | 'evidence_note' | 'supersession';
  scope: 'global' | 'workspace' | `project:${string}`;
  title: string;
  summary: string;
  sourceKind: 'critic_pattern' | 'pm_chat' | 'artifact' | 'explicit';
  sourceRef: string;
  status: 'draft' | 'pending_pm' | 'approved' | 'rejected' | 'deferred' | 'superseded';
  supersedesId?: string;
  supersededById?: string;
  createdAt: string;
  updatedAt: string;
};
```

### MCP Actions (Full Spec)

| Action | Description |
|--------|-------------|
| `detect` | Scan recent chat/artifact for candidate signals |
| `list` | List candidates by status |
| `detail` | Show candidate with related rules/artifacts |
| `approve_new` | Approve as new rule/decision |
| `approve_update` | Approve as update to existing |
| `approve_supersede` | Approve and mark old item superseded |
| `edit` | Modify candidate before approve |
| `reject` | Reject candidate |
| `defer` | Postpone decision |
| `retire` | Retire old approved item |

### PM Decision Required

1. Full spec (6.A-F, 4-8 jam) atau simplified (6.A+B+D, 1-2 jam)? **→ FULL SPEC**
2. JSON first atau langsung DB? **→ LANGSUNG DB**
3. New MCP tool `decision_candidates` atau extend `feedback_rules`? **→ EXTEND `feedback_rules`**

### Execution Plan (Full Spec)

#### 6.A — DB Schema (30 min)

Migration file: `migrations/xxx_decision_candidates.sql`

```sql
CREATE TABLE decision_candidates (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('rule', 'decision_note', 'workflow_preference', 'evidence_note', 'supersession')),
  scope TEXT NOT NULL, -- 'global' | 'workspace' | 'project:<slug>'
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  proposed_action TEXT,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('critic_pattern', 'pm_chat', 'artifact', 'explicit')),
  source_ref TEXT, -- chat turn id, artifact id, etc
  source_quote TEXT, -- relevant snippet
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_pm', 'approved', 'rejected', 'deferred', 'superseded', 'retired')),
  health TEXT DEFAULT 'active' CHECK (health IN ('active', 'stale', 'contradicted', 'superseded', 'retired')),
  resolution_kind TEXT CHECK (resolution_kind IN ('new', 'duplicate', 'update', 'conflict', 'supersede', 'obsolete')),
  resolution_target_ids TEXT[], -- ids of related existing items
  resolution_reason TEXT,
  supersedes_id TEXT REFERENCES decision_candidates(id),
  superseded_by_id TEXT REFERENCES decision_candidates(id),
  confidence INTEGER DEFAULT 50,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE decision_candidate_artifacts (
  candidate_id TEXT REFERENCES decision_candidates(id) ON DELETE CASCADE,
  artifact_id TEXT NOT NULL,
  artifact_type TEXT, -- executor, advisor, swarm, etc
  relationship TEXT DEFAULT 'source', -- source, derived, supersedes
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (candidate_id, artifact_id)
);

CREATE INDEX idx_decision_candidates_status ON decision_candidates(status);
CREATE INDEX idx_decision_candidates_scope ON decision_candidates(scope);
CREATE INDEX idx_decision_candidates_type ON decision_candidates(type);
```

#### 6.B — Candidate Detector (1 jam)

File: `lib/composer/candidate-detector.ts`

**Input sources:**
1. **Critic patterns** — reuse existing `feedback-loop.ts` tracker
2. **PM chat signals** — detect correction phrases:
   - "harusnya ...", "yang benar ...", "jangan ... karena ..."
   - "ini bukan generic", "kalau X, harus Y"
   - PM explains repeatable principle
3. **Artifact events** — artifact promoted, plan achieved
4. **Explicit** — PM says "jadikan rule", "approve this"

**Output:**
```ts
type DetectedCandidate = {
  type: CandidateType;
  scope: string;
  title: string;
  summary: string;
  sourceKind: SourceKind;
  sourceRef: string;
  sourceQuote?: string;
  confidence: number;
};
```

**Integration point:** Hook into `post_answer` or dedicated `/detect_candidates` endpoint.

#### 6.C — Resolver (2 jam)

File: `lib/composer/candidate-resolver.ts`

**Compare candidate against:**
- Existing `decision_candidates` (approved/pending)
- Legacy `config/rules/*.md` files
- `policy_rules` / `policy_proposals` tables (if used)

**Matching dimensions:**
- scope match
- type match
- title/summary similarity (normalized text, optional embedding later)
- source recency

**Resolution output:**
```ts
type CandidateResolution = {
  kind: 'new' | 'duplicate' | 'update' | 'conflict' | 'supersede' | 'obsolete';
  targetIds: string[];
  previousSummary?: string;
  reason: string;
};
```

**Rules:**
- `duplicate` → don't create, just notify
- `update` → link to existing, PM decides
- `conflict` → surface both, PM decides
- `supersede` → mark old as superseded after approval
- `new` → proceed normally

#### 6.D — Extend `feedback_rules` MCP Tool (1.5 jam)

File: `mcp/tool-handlers.ts` — extend existing `feedback_rules` handler

**New actions:**

| Action | Params | Description |
|--------|--------|-------------|
| `detect` | `{ source?: 'all' \| 'chat' \| 'critic' \| 'artifact' }` | Scan for candidates, return drafts |
| `list` | `{ status?: string, scope?: string, limit?: number }` | List candidates |
| `detail` | `{ id: string }` | Full candidate with resolution + related |
| `approve_new` | `{ id: string }` | Approve as new |
| `approve_update` | `{ id: string }` | Approve as update to target |
| `approve_supersede` | `{ id: string }` | Approve and supersede target |
| `edit` | `{ id: string, title?: string, summary?: string, scope?: string }` | Edit before approve |
| `reject` | `{ id: string, reason?: string }` | Reject candidate |
| `defer` | `{ id: string }` | Postpone |
| `retire` | `{ id: string }` | Retire approved item |

**Backward compat:**
- Keep existing actions: `stats`, `list`, `approve`, `reject`
- `approve` → alias to `approve_new`
- Old JSON state (`data/feedback-loop-state.json`) → one-time migrate to DB

#### 6.E — Artifact Linkage (1 jam)

File: `lib/composer/candidate-artifact-link.ts`

**When candidate detected from artifact:**
1. Check artifact exists in `artifact_registry`
2. Check lifecycle state (promotable/promoted)
3. Link via `decision_candidate_artifacts` table
4. When candidate approved → update artifact lifecycle if needed

**When old candidate superseded:**
1. Find linked artifacts
2. Mark artifact-derived knowledge as stale (optional)

#### 6.F — Migration + Cleanup (1 jam)

1. **Migrate legacy data:**
   - `data/feedback-loop-state.json` → `decision_candidates` table
   - `config/rules/*.md` → `decision_candidates` with `status='approved'`

2. **Update `feedback-loop.ts`:**
   - Keep pattern tracker
   - Change output: instead of JSON file → insert to `decision_candidates` table
   - Remove proposal storage logic (DB handles it)

3. **Deprecation path:**
   - `feedback_rules` tool stays, actions extended
   - JSON files become read-only fallback for no-DB mode

### Verification

After each sub-phase:
1. `npm run typecheck`
2. `npm run test`

After 6.F complete:
1. MCP tool `feedback_rules` actions work
2. Candidates persist to DB
3. Resolver detects duplicate/update/supersede
4. Old JSON data migrated
5. Artifact linkage works

### Estimated Timeline

| Sub-phase | Effort | Cumulative |
|-----------|--------|------------|
| 6.A | 30 min | 30 min |
| 6.B | 1 jam | 1.5 jam |
| 6.C | 2 jam | 3.5 jam |
| 6.D | 1.5 jam | 5 jam |
| 6.E | 1 jam | 6 jam |
| 6.F | 1 jam | 7 jam |

**Total: ~7 jam** (bisa split across sessions)

---

## Summary

Topic 9-16 follow-up **implementation complete**. Remaining:
- Phase 6 (decision candidates) = new feature, butuh PM decision untuk proceed
