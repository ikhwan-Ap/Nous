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

- repo/index cleanup: tracked ignored files, framework/tools/Docker/tmp probes.
- route ownership cleanup.
- defer source path rename unless PM explicitly approves.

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
