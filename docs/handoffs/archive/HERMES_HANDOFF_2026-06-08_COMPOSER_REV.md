============================================
HERMES AGENT HANDOFF — Composer Operational Layers A0/A2/A4/A6
Handoff ID: H-COMPOSER-REV-001
Date: 2026-06-08
============================================

## Mission Alignment
Mission ID: Composer Rev (A0+A2+A4+A6)
Scope: Hermes framework — add missing operational layers
Alignment: All actions within hermes_framework scope / no SmartPOS code touched

## What Was Done

### 1. A0 — Workspace State Event Listener (NEW)
- Created Postgre migration: `architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql`
  - 4 tables: workspace_sessions, llm_metrics, project_topic_sources, risk_heuristic_logs
- Created `lib/workspace-state.ts` (169 lines)
  - `initWorkspaceSession()` — create session with git auto-scan (branch + touched files)
  - `getWorkspaceSession()` — retrieve by session_token (with expiry)
  - `switchProject()` — change active project + re-scan repo
  - `updateSessionActivity()` — patch touched files / active file
  - `scanRepo()` — manual git re-scan
  - `expireSessions()` — cleanup old sessions
  - `listActiveSessions()` — list all active by project
  - `persistTokenBurn()` — save LLM metrics to Postgre
  - `getTokenBurnSummary()` — aggregate token burn per role
- Integrated into `telegram-assistant.ts`: session auto-created on first message
- Integrated into `context-pack.ts`: workspace anchor added to pack output

### 2. A4 — Risk Heuristic Fallback (NEW)
- Created `lib/risk-heuristic.ts` (155 lines)
  - 5 domain regex rule sets: rbac, tenant, payment, stock, notification
  - `assessPathRisk()` — check path against hardcoded zones then heuristics
  - `tagUnknownSensitive()` — detect unknown paths matching sensitive keywords
  - `assessTextRisk()` — detect sensitive keywords in text content
  - `comprehensiveRiskAssessment()` — combined path + text assessment
  - `formatRiskSummary()` — human-readable risk report
- Integrated into `context-pack.ts`: risk candidates added to pack output

### 3. A4 — Context Budget Trimming Strategy (NEW)
- Created `lib/context-builder.ts` (158 lines)
  - 5-level priority: authority > repo map > symbol outline > snippets > full files
  - `extractSymbolOutline()` — regex-based symbol extraction (imports, exports, functions, classes, routes, guards)
  - `buildRepoMap()` — directory tree scanner (max depth 2)
  - `buildStructuredContext()` — priority-sorted trimmer with summarize
  - `createContextSections()` — build sections from authority + code hits + other hits
  - `estimateTokens()` — rough char/4 estimation
- Integrated into `context-pack.ts`: structured trimming with authority docs prioritized

### 4. A2/A6 — Escalation Tier System (NEW)
- Created `lib/escalation-tier.ts` (138 lines)
  - Tier 0: internal repair (missing line ref, format error, evidence gap)
  - Tier 1: DISCUSS_FURTHER to user (insufficient evidence)
  - Tier 2: NEEDS_PM_REVIEW (authority conflict, business decision)
  - Tier 3: BLOCKED (policy violation, write intent, runtime)
  - `determineEscalationTier()` — decision function
  - `getEscalationVerdict()` — tier → advisor verdict mapping
  - `formatEscalationResult()` — human-readable output
- Integrated into `advisor-loop.ts`:
  - Read-only missions: bypass tiered escalation (preserve old behavior)
  - Execution/high-risk missions: full tiered escalation applied
  - Token burn persisted after each pipeline run
  - Policy gates only treated as violations during execution intent

### 5. Telegram /project Command (MODIFIED)
- Updated `telegram-assistant.ts` (added ~90 lines)
  - `/project` — list all projects from DB
  - `/project add <slug> <name>` — insert project + default topic source
  - `/project <slug>` — switch active project
  - Session auto-init on first message
  - Reply header includes active project, branch, event source

### 6. Context Pack & Advisor Loop Updates (MODIFIED)
- `context-pack.ts`: added workspace anchor, risk candidates, structured trimming, `WorkspaceAnchor` type, `ContextPackInput.workspace` field
- `advisor-loop.ts`: tiered escalation, read-only bypass, token burn persistence, policy violation only on execution

## Files Created (5)

| File | Lines | Purpose |
|------|-------|---------|
| `architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql` | 80 | 4 new tables for A0 + token burn + import |
| `architecture/scripts/hermes/lib/workspace-state.ts` | 169 | A0 session CRUD + token burn persistence |
| `architecture/scripts/hermes/lib/risk-heuristic.ts` | 155 | A4 risk detection fallback |
| `architecture/scripts/hermes/lib/context-builder.ts` | 158 | A4 structured context trimming |
| `architecture/scripts/hermes/lib/escalation-tier.ts` | 138 | A2/A6 tiered escalation |

## Files Modified (3)

| File | Changes | Purpose |
|------|---------|---------|
| `architecture/scripts/hermes/lib/context-pack.ts` | +40 lines | A0 workspace + A4 risk candidate + A4 trimming |
| `architecture/scripts/hermes/lib/advisor-loop.ts` | +40 lines | A2/A6 escalation + token burn persist |
| `architecture/scripts/hermes/telegram-assistant.ts` | +90 lines | /project command + session management |

## Plan Updated

| File | Purpose |
|------|---------|
| `HERMES_COMPOSER_REVISION_PLAN.md` | Full plan with implementation status, acceptance criteria, deployment checklist |

## Evidence

| Ladder | Item | Result |
|--------|------|--------|
| L0 | 258/258 tests PASS | verified (t=32s, 0 fail) |
| L0 | 5 new module files created | verified |
| L0 | 3 existing files modified | verified |
| L0 | 1 SQL migration created | verified |
| L1 | Read-only missions preserve old behavior | verified (advisor-loop test 3, 6) |
| L1 | C-016 BLOCKED (mission classifier) | verified (test 1) |
| L1 | Required stage timeout → NEEDS_PM_APPROVAL | verified (test 4, 5) |
| L1 | Route-driven escalation chain works | verified (test 7, 8) |
| L1 | Parallel mode collects all stages | verified (test 6) |
| L2 | Policy gates informational during read-only | implemented in advisor-loop |
| L2 | Risk heuristic detects unknown sensitive paths | implemented in risk-heuristic.ts |
| L2 | Token burn persisted after each mission | implemented in advisor-loop + workspace-state |
| L4 | P-003 autonomous | PASS — no execution, analysis only |
| L4 | P-001..P-013 policy matrix | PASS — unchanged, enforced |

## Hard Guards — NOT Touched

```txt
- Runtime tetap NOT_ENABLED
- P-003 autonomous tetap BLOCKED
- C-016 SmartPOS execution tetap BLOCKED
- DEC-007 runtime enable tetap deferred
- Raw 1K RAG tetap BLOCKED
- Schema/seed/code SmartPOS tidak disentuh
- Executor wiring tetap absent (A8 dry-run)
```

## Known Limitations

```txt
1. Token burn endpoint /api/metrics/tokens: schema ready, no HTTP handler yet
2. n8n Import endpoint: schema ready, no HTTP handler yet
3. Context builder fallback to old .slice() if structured fails (safety net)
4. Symbol outline regex-based, not AST — sufficient for analysis phase
5. Session state uses Postgre, not Redis — Postgre already available
```

## EXIT / GATE CRITERIA

```txt
G1. ✅ 258/258 tests PASS (0 fail, 0 skipped)
G2. ✅ All existing tests green — no regressions
G3. ✅ Read-only missions preserve old behavior
G4. ✅ C-016 BLOCKED acceptance still works
G5. ✅ Mission boundary unchanged
G6. ✅ Policy P-001..P-013 unchanged
G7. ✅ Hard guards unchanged (runtime, autonomous, executor)
G8. ✅ New modules: workspace-state, risk-heuristic, context-builder, escalation-tier
G9. ✅ Context pack extended with workspace + risk candidates + trimming
G10. ⚠ Migration SQL needs manual execution before deployment
```

## Next Session

```txt
1. Run migration: psql -f architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql
2. Manual smoke test: Telegram /project command
3. Monitor llm_metrics table for token burn data
4. Create /api/metrics/tokens HTTP endpoint
5. Create /api/projects/import HTTP endpoint
6. Write unit tests for new modules (workspace-state, risk-heuristic, context-builder, escalation-tier)
```

## PM Activation Required For

```txt
- Migration execution (DB change)
- Runtime enable (DEC-007)
- Any SmartPOS code execution
```
