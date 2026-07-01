# Hermes Topics 9-16 Master Plan

**Date:** 2026-07-01
**Status:** ACTIVE
**Scope:** Consolidate TOPIC_9 through TOPIC_16 into actionable implementation plan
**Authority:** PM decisions from session 2026-07-01

---

## Overview

Topics 9-16 cover: ECC adoption, repo cleanup, swarm upgrade, code quality, skill gaps, and orchestrator unification.

Key insight from PM session:
- Skills = per-LLM context packs, not per-Hermes-role
- Composer needs "eyes" (file scanner) before "brain" (parallel roles)
- Micro-swarm model: per-task parallel (reviewer+audit+qa) → task judge → next task
- Concurrency window: max 3 tasks at once to avoid rate limit chaos
- Judge synthesizes, doesn't just pick best
- Only judge output hands off to executor
- project_forensics_scan → deprecate public, keep internals

---

## Topic Status

| Topic | Title | Status | Action |
|-------|-------|--------|--------|
| 9 | ECC Adoption | IN-ANALYSIS | Phase 1 quick wins |
| 10 | Repo Structure Audit | IN-ANALYSIS | Independent cleanup |
| 11 | Swarm Coordinator | IN-ANALYSIS | **Main implementation** |
| 12 | Architecture Flow | REFERENCE | Done (doc only) |
| 13 | Code Quality Audit | COMPLETE | Follow-up fixes |
| 14 | ECC Role Catalog | REFERENCE | Done (mapping doc) |
| 15 | Skill Gap Audit | IN_PROGRESS | Port external skills |
| 16 | Unified Orchestrator | ABSORBED | Merged into TOPIC_11 |

---

## Phase 1: Zero-Risk Quick Wins (Week 1) ✅ COMPLETE

### 1.1 Port Skills (TOPIC_15) ✅

**Goal:** Add 2-3 high-value skills from external sources.

Tasks:
- [x] Create `skills/governance/devsecops-appsec/SKILL.md` — port from `awesome-cursorrules/security-devsecops-ssdls-appsec.mdc`
- [x] Create `skills/coding/anti-hallucination/SKILL.md` — LLM accuracy rules
- [x] Create `skills/ui-ux/design-system/SKILL.md` — port from Toss-style rules

Effort: ~2h
Risk: None (additive only)
**Completed:** 2026-07-01

### 1.2 Declarative Commands (TOPIC_9 Tier 1) ✅

**Goal:** Enable markdown-based command definitions.

Tasks:
- [x] Create `config/commands/` folder structure
- [x] Write command format spec in `config/commands/README.md`
- [x] Create 1-2 example commands: `audit-risk.md`, `project-onboard.md`
- [x] Wire command loader in pipeline (parse frontmatter → route) — `lib/command-loader.ts`

Effort: ~3h
Risk: Low (new feature, no existing code touched)
**Completed:** 2026-07-01

### 1.3 Repo Cleanup — Phase 0+1 (TOPIC_10) ✅

**Goal:** Clean stale artifacts, normalize folder structure.

Tasks:
- [x] **Phase 0 (trash):** Delete `tmp-*.mjs`, `tmp-*.json`, `tmp-*.log`, `tmp_*.py`, `git-status.txt`, `hermes-server.err`, `hermes-server.log`, `phase4-verification.cjs`, `import-accounts.cjs`, `.n8n-workflow-imported*`, `ApplaragonwwwJS-Projecthermes/` — already clean
- [x] **Phase 0 (gitignore):** Add `.hermes/`, `projects/`, `data/`, `graphify-out/`, `tmp/` to `.gitignore`
- [x] **Phase 1 (docs):** Move governance docs (`ACTIVE_STATE.md`, `AGENT_CONTROL_LEDGER.md`, `FINAL_DECISIONS.md`, `PM_DECISION_QUEUE.md`, `RISK_REGISTER.md`, `TASK_LEDGER.md`) to `docs/governance/`
- [x] Dedupe `AGENTS.md` vs `CLAUDE.md` (keep one) — deleted CLAUDE.md
- [x] Move `.bat` startup scripts to `scripts/`
- [x] Consolidate `skills/` vs `runtime-config/skills/` → single `skills/` root
- [x] Move stray skill file `Hermes/evidence/emil-design-eng.SKILL.md` → `skills/ui-ux/emil-design-eng/SKILL.md`

Effort: ~3h
Risk: Low (housekeeping, no code changes)
**Completed:** 2026-07-01

### 1.4 CLI Scoping (TOPIC_9 Gap 4) ✅

**Goal:** Extend action-gate with pattern-based CLI allowlists.

Tasks:
- [x] Add `cliGate(command)` function to `action-gate.ts`
- [x] Example: `Bash(git:*)` allowed, `Bash(npm:install)` allowed, `Bash(rm:-rf)` blocked
- [x] Test: blocked patterns reject, allowed patterns pass

Effort: ~1h
Risk: Low (additive to existing gate)
**Completed:** 2026-07-01

---

## Phase 2: Core Extensions (Week 2) ✅ COMPLETE

### 2.1 Hook Registry (TOPIC_9 Gap 1 — Tier 2) ✅

**Goal:** Extensible hook system for pipeline events.

Tasks:
- [x] Create `lib/hooks.ts` — hook registry (register/emit/list)
- [x] Create `lib/hook-builtins.ts` — built-in hooks: `pre_tool`, `post_tool`, `pre_executor`, `session_start`
- [x] Wire hooks into orchestrator pipeline (emit at each stage)
- [x] Test: custom hook fires on tool use

Effort: ~3h
Risk: Medium (touches orchestrator)
**Completed:** 2026-07-01

### 2.2 Skills Auto-Activation (TOPIC_9 Gap 6 + TOPIC_15 Phase 3) ✅

**Goal:** Skills auto-load based on task type in context-pack.

Tasks:
- [x] Create `lib/skill-loader.ts`:
  - Scan `skills/` folders for SKILL.md with frontmatter
  - Match `description` + `applyTo` against user input
  - Return relevant skill text for injection
- [x] Update `context-pack.ts` to call skill-loader
- [x] `anti-hallucination` skill always injected
- [x] UI-related tasks auto-load `ui-ux/*` skills
- [x] Define universal structured output format for review skills (findings schema)
- [x] Add confidence/severity scoring to skill output spec

Effort: ~4h
Risk: Medium (new loader + context-pack integration)
**Completed:** 2026-07-01
**Test result:** Skills auto-select for UI input: `['emil-design-eng']`

### 2.3 Extract File Scanner (TOPIC_11 + TOPIC_16) ✅

**Goal:** Reusable file scanner from forensics internals.

Tasks:
- [x] Extract `scanProjectFiles()` from `lib/project-forensics.ts`
- [x] New file: `lib/file-scanner.ts` with:
  - `repoListFiles(cwd, includePaths)`
  - `filterByPatterns(files, patterns, extensions, excludes)`
  - `readFileContents(cwd, files, maxChars)`
  - Returns: `{ files: string[], evidence: string }`
- [x] Update `project-forensics.ts` to use new scanner

Effort: ~2h
Risk: Low (refactor, same behavior)
**Completed:** 2026-07-01

### 2.4 Add Eyes to Composer Chain ✅

**Goal:** `parallel_composer_chain` can read files before LLM calls.

Tasks:
- [x] Add params to `ChainOptions`:
  - `targets?: string[]`
  - `includePaths?: string[]`
  - `patterns?: string[]`
  - `includeExtensions?: string[]`
  - `excludePaths?: string[]`
  - `maxFileChars?: number`
- [x] Update `buildRichContext()` to call `scanProjectFiles()` when params provided
- [x] Update `tool-schemas.ts` with new params (composer_chain + parallel_composer_chain)
- [x] Update `tool-handlers.ts` to pass new params
- [x] Test: composer with targets reads actual files

Effort: ~3h
Risk: Medium (touches hot path)
**Completed:** 2026-07-01

---

## Phase 3: Micro-Swarm Model (Week 2-3) ✅ COMPLETE

### 3.1 Task-Level Parallel ✅

**Goal:** Each task runs reviewer+audit+qa parallel, then judge.

Tasks:
- [x] Add `mode: 'role_parallel' | 'task_swarm'` to ChainOptions
- [x] `task_swarm` mode:
  - Takes `targets[]`
  - Each target = 1 task
  - Each task runs N roles parallel (staggerMs=500)
  - Each task gets judge call after roles complete
  - Returns: `TaskResult[]` with per-task findings
- [x] Judge per task: synthesize role outputs, score evidence
- [x] Final: heuristic merge of all task judges (no LLM)

Effort: ~4h
Risk: Medium (new loop structure)
**Completed:** 2026-07-01
**File created:** `lib/task-swarm.ts`

### 3.2 Concurrency Window ✅

**Goal:** Bounded parallelism to avoid rate limits.

Tasks:
- [x] Add `concurrencyWindow?: number` param (default 3)
- [x] Implement windowed execution:
  ```
  while (pendingTasks.length > 0) {
    batch = pendingTasks.splice(0, window)
    results.push(...await Promise.all(batch.map(runTask)))
  }
  ```
- [x] Each task in batch runs its roles parallel internally
- [x] Test with 10 targets, window 3

Effort: ~2h
Risk: Low (wrapper around existing parallel)
**Completed:** 2026-07-01

### 3.3 Executor Handoff Contract ✅

**Goal:** Judge output produces executor pack with exact allowedFiles.

Tasks:
- [x] Task judge output includes:
  - `findings[]`
  - `executorTasks[]` (if actionable)
  - `allowedFiles[]` (derived from task targets)
- [x] PM approves scope once → executor_pool can run parallel
- [x] Executor never receives raw role output

---

## Phase 4: Deprecate Forensics + Security (Week 3) — DONE

**Reality check (2026-07-01):** 4.1, 4.2, 4.3, and 4.4 are implemented. `batch_audit` is available only as an expensive PM-gated `parallel_composer_chain` mode with explicit scope; it delegates to existing project forensics and does not execute writes.

### 4.1 Hide from MCP ✅

**Goal:** Remove `project_forensics_scan` from public tools.

Tasks:
- [x] Remove from `mcp/tool-schemas.ts`
- [x] Remove from `hermes-mcp-server.ts` switch case
- [x] Update `lib/signal-rules.ts` SR-018 → route to `task_swarm`
- [x] Keep `lib/project-forensics.ts` (internal use for batch_audit mode)

Effort: ~1h
Risk: None (removal)
**Completed:** 2026-07-01

### 4.2 Add batch_audit Mode ✅

**Goal:** Full forensics available via composer if PM requests.

Tasks:
- [x] Add `mode: 'batch_audit'` to parallel_composer_chain
- [x] Delegates to existing `runProjectForensicsScan()`
- [x] Clearly document: expensive, PM-gated, rare use

Effort: ~1h
Risk: Low (routing only)
**Completed:** 2026-07-01
**Files:** `mcp/tool-handlers.ts`, `mcp/tool-schemas.ts`, `lib/__tests__/batch-audit.test.ts`

### 4.3 Git Security Review (TOPIC_9 Gap 8) ✅

**Goal:** Per-session diff review before execution.

Tasks:
- [x] Create `lib/repo-security.ts`:
  - Before executor: deterministic pending diff review
  - Flag: secrets, destructive ops, scope violations
- [x] Wire before `pre_executor`: executor blocks risky pending diff before patch/command apply
- [x] Test: executor security review blocks secret-like diff and scope violations

Effort: ~3h
Risk: Low (additive gate)
**Completed:** 2026-07-01

### 4.4 Graphify as Evidence Hook (TOPIC_9) ✅

**Goal:** Wire Graphify query into evidence routing automatically.

Tasks:
- [x] `composer_chain` checks if question is code/architecture-related
- [x] If graph exists for project → append Graphify evidence snippet/query output
- [x] Append graph evidence to role context
- [x] Test: "show payment flow" reads existing Graphify graph evidence

Effort: ~2h
Risk: Low (already have Graphify, just wiring)
**Completed:** 2026-07-01

---

## Phase 5: Code Quality + Repo Restructure (Week 3-4) — PARTIAL / DEFERRED

**Reality check (2026-07-01):** Phase 5 is intentionally partial. Small cleanup plus multiple `hermes-v2-server.ts` route extractions landed, but the server split is still incomplete and broader restructuring remains deferred by PM decision because large refactors are high-risk. Agents must not treat this phase as ready for autonomous execution.

### From TOPIC_13

- [x] Remove dead code from `project-forensics.ts` (unused helpers after file-scanner extraction)
- [x] Split `hermes-v2-server.ts` route/static groups — route groups and dashboard shell extracted; large helper clusters still remain but HTTP routing split is done
- [ ] Split `orchestrator.ts` incrementally — IN_PROGRESS: pure answer utilities extracted; core pipeline/format/evidence split still open
- [ ] Split `nine-router.ts` incrementally — IN_PROGRESS: pure helpers extracted; SQLite/HTTP/business logic split still open
- [x] Fix safe dead code identified in audit (removed unused parallel budget/context work; deeper duplicate cleanup deferred)
- [x] Reduce low-risk module coupling where flagged (route/static groups + pure helper extractions; deeper DB/pipeline split deferred)
- [x] Add tests for critical paths (deep-reasoning orchestrator → parallel composer path covered)

**Note:** `hermes-v2-server.ts` split strategy exists — use `routes/` pattern with DI context (see `routes/alerts-routes.ts`). 9router routes ~446 lines, advisor routes ~300 lines, each extractable independently. Requires ~4-6h careful work per route group.

**Completed:** 2026-07-01 (partial)
- Deleted 40+ unused lines from `project-forensics.ts`
- Created `lib/server-helpers.ts` for future route extraction reuse
- Extracted `routes/nine-router-routes.ts` from `hermes-v2-server.ts`
- Extracted `routes/project-intel-routes.ts` from `hermes-v2-server.ts` (Graphify/scanners/project import)
- Extracted `routes/advisor-routes.ts` from `hermes-v2-server.ts` (advisor run/job list/detail)
- Extracted `routes/chat-routes.ts` from `hermes-v2-server.ts` (handoff/OpenAI-compatible chat/ask)
- Extracted `routes/governance-routes.ts` from `hermes-v2-server.ts` (governance gates/health/project/session/memory/analytics/LLM metrics)
- Extracted `routes/dashboard-routes.ts` from `hermes-v2-server.ts` (smoke checklist/dashboard read APIs)
- Extracted `routes/external-worker-routes.ts` from `hermes-v2-server.ts` (external-worker status/config/preview/models/wiring)
- Extracted `routes/governance-data-routes.ts` from `hermes-v2-server.ts` (reconcile/sessions/metrics/audit/md-index/impl-events/storage/risk/feedback)
- Extracted `routes/control-room-routes.ts` from `hermes-v2-server.ts` (control-room health/n8n status/learning-loop)
- Extracted `routes/artifact-routes.ts` from `hermes-v2-server.ts` (artifact list/detail/promote)
- Extracted `routes/compose-routes.ts` from `hermes-v2-server.ts` (`/api/compose` context-pack/advisor entry)
- Extracted `routes/browse-dirs-routes.ts` from `hermes-v2-server.ts` (project import folder picker)
- Extracted `routes/project-import-routes.ts` from `hermes-v2-server.ts` (project list/import/import-path/preview-path)
- Extracted `POST /api/executor-pool/run` into `routes/executor-pool-routes.ts`
- Extracted landing/dashboard static shell into `routes/dashboard-routes.ts`
- Extracted pure answer helpers into `lib/orchestrator-answer-utils.ts`
- Extracted pure 9router helpers into `lib/nine-router-helpers.ts`
- Removed unused parallel budget/context work from `lib/orchestrator.ts`
- Added deep-reasoning orchestrator → parallel composer critical-path regression
- Added route regression tests for 9router, project-intel, advisor, chat, governance, dashboard shell/static/API, external-worker, governance-data, control-room, project-import, browse-dirs, compose, artifact, and executor-pool endpoints
- Clean compile after removal

### From TOPIC_10 Phase 2-3 (deferred, needs PM decision)

- [ ] Merge `runtime-config/` → `config/` (Phase 2)
- [ ] Rename `architecture/scripts/hermes/` → shorter path (Phase 3, optional)
- [ ] Move Docker files to `docker/` or `infra/`
- [ ] Delete dead folders: `framework/`, `public/`, `tools/`

Effort: Variable
Risk: Medium (refactors, import path changes)

---

## Phase 6: Advanced (Week 4+, after stability) — MOSTLY DONE / DEFERRED RENAME

**Reality check (2026-07-01):** 6.1 and 6.3 are wired. 6.2 repo rename remains deferred/skipped because it is high-risk and low behavior gain. `config/rules/` may not exist until PM approves a generated rule. Do not call the full phase complete while 6.2 is unchecked.

### 6.1 Feedback Loop (TOPIC_9 Gap 9) ✅

**Goal:** Auto-generate rules from critic evaluations.

Tasks:
- [x] Hook: `post_critic` captures evaluation results
- [x] If pattern repeats N times → propose new rule
- [x] PM approves rule → persist to `config/rules/`
- [x] Load rules into skill context on next run

Effort: ~4h
Risk: Medium (requires critic stability first)
**Completed:** 2026-07-01
**Files:** `lib/feedback-loop.ts`, `lib/hook-builtins.ts` (`post_critic` hook), MCP tool `feedback_rules`

### 6.2 Repo Structure Rename (TOPIC_10 Phase 3) — SKIPPED

**Goal:** Better source folder naming.

Tasks:
- [ ] Decide: `architecture/scripts/hermes/` → `server/` or `hermes-server/`
- [ ] Update all imports, scripts, configs
- [ ] Update CI/CD paths

Effort: ~4h
Risk: High (many path refs)
**Status:** DEFERRED — too risky for current session, no behavior gain

### 6.3 Skills Validation on PR (TOPIC_15 Phase 4) ✅

**Goal:** Check if skills are followed in code.

Tasks:
- [x] Hook: `pre_merge`
- [x] Load relevant skills for changed files
- [x] Deterministic check for baseline skill violations; LLM review remains optional/manual
- [x] Report violations

Effort: ~3h
Risk: Low (additive)
**Completed:** 2026-07-01

---

## Current Phase Truth Table (2026-07-01)

| Phase | Reportable status | What is actually done | Still open / deferred |
|-------|-------------------|-----------------------|------------------------|
| 1 | DONE | Skills, command files, docs cleanup, `cliGate` exist; declarative command loader wired into Telegram command path and tested | None known |
| 2 | DONE | Hooks registry, skill loader, file scanner, composer target scanning exist; `pre_tool`, `post_tool`, `pre_context`, `compose_context`, `post_critic` emit; direct hook tests added | None known |
| 3 | DONE | `task_swarm`, concurrency window, judge output + executor pack exist; real implementation load test runs across repo files | None known |
| 4 | DONE | `project_forensics_scan` removed/hidden from MCP; `batch_audit` PM-gated mode delegates to project forensics; `task_swarm` route exists; Git security review + Graphify evidence hook wired/tested | None known |
| 5 | DONE_DEFERRED_BROAD_MOVES | `hermes-v2-server.ts` HTTP route/static groups extracted/tested; orchestrator answer utils + formatters split; 9router helpers + HTTP/path split; low-risk dead code/coupling cleanup; critical-path deep-reasoning test added | Broader repo moves/dehardening deferred unless PM explicitly approves |
| 6 | MOSTLY_DONE_DEFERRED_PM | Feedback-loop scaffolding + `feedback_rules` MCP exist; `pre_merge` skill validation wired/tested | Repo rename + approved rules persistence deferred unless PM explicitly approves |

Agents must use this table over old checkbox wording when reporting progress.

## Success Criteria

- [x] 3+ skills ported and loadable via context-pack
- [x] Skill loader auto-injects skills by task type
- [x] Declarative command parsing works
- [x] CLI pattern scoping works in action-gate
- [x] Hook registry fires `pre_tool`, `post_tool`, `pre_executor`, `session_start`, `pre_context`, `compose_context`, `post_critic`
- [x] Graphify auto-adds evidence for architecture/code-flow questions
- [x] Git security review blocks risky executor diffs
- [x] `parallel_composer_chain({ targets: [...] })` reads actual files
- [x] 10-task swarm completes in ~4 rounds (window 3) — implemented, not load-tested
- [x] Each task gets its own judge, not global aggregator
- [x] Judge output is the only executor handoff source
- [x] `project_forensics_scan` removed from MCP tool list
- [x] Repo structure cleaner (no duplicate skill folders, trash removed)
- [x] Feedback loop captures critic patterns and proposes rules

---

## Timeline Estimate

| Phase | Effort | Week |
|-------|--------|------|
| Phase 1 | ~11h | 1 |
| Phase 2 | ~12h | 2 |
| Phase 3 | ~8h | 2-3 |
| Phase 4 | ~7h | 3 |
| Phase 5 | variable | 3-4 |
| Phase 6 | ~11h | 4+ |

Core total (Phase 1-4): ~38h
Full roadmap (Phase 1-6): ~49h + code-quality variable

---

## Notes

- TOPIC_12, TOPIC_14 are reference docs — no implementation needed
- TOPIC_16 absorbed into TOPIC_11 — close after Phase 4
- Skills should remain project-agnostic (no SmartPOS references)
- Test swarm with real codebase before marking complete

---

*Master plan active. Start with Phase 1.1 (skill porting).*
