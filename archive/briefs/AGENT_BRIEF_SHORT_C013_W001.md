============================================
HERMES AGENT BRIEF — Mission C-013
Brief ID: B-C013-001 (SHORT)
Worker: W-001 / Role: R-PLAN (Planner)
Date: 2026-06-06
Phase Gate: Phase 3 baseline PASS
Policy Guardrail: PHASE_4_RISK_POLICY_MATRIX_DRAFT.md
Phase 4 Runtime: NOT_ENABLED
Mode: READ_ONLY / PLANNING ONLY
============================================

## PM COMMAND (verbatim)

"Hermes, prepare agents for C-013 stock divergence."

## YOUR ROLE

R-PLAN (Planner). Read-only analysis. No execution. No code change.
You produce a divergence analysis report and handoff to W-002 for review.

## FILES TO INSPECT (read-only)

1. `hermes/projects/my-monorepo/STOCK_DIVERGENCE_REPORT_PLAN.md` (full file)
2. `my-monorepo/apps/backend/prisma/seed/scopeAssignment.seed.js` (tenant/branch context lines; path corrected per C-C013-003)
3. `hermes/projects/my-monorepo/PHASE_3B_BUSINESS_CONTROL_SURFACE_AUDIT.md` (RBAC baseline reference)

## ALLOWED ACTIONS

- Read all Hermes governance docs
- Read SmartPOS plan files (read-only, no DB connection)
- Analyze the read-only SQL sketch in STOCK_DIVERGENCE_REPORT_PLAN.md
- Generate draft analysis report as markdown in `hermes/drafts/C-013-analysis.md`
- Generate follow-up checklist
- Document tenant/branch scope assumptions

## FORBIDDEN ACTIONS

- Modify SmartPOS source code
- Run stock correction / migration / seed / cutover (P-009 BLOCKED)
- Write to Postgre canonical state (P-002 BLOCKED)
- Raw RAG / vector indexing (P-002 BLOCKED)
- Autonomous execution / auto-fix (P-003 BLOCKED)
- Mutate FINAL_DECISIONS.md (P-010 PM ONLY)
- Mutate PHASE_GATE_CHECKLIST.md (P-011/P-012 BLOCKED)
- Production deploy/migrate/seed
- Access PII/customer data from seed files
- Execute SQL against any database (local or production)

## EVIDENCE REQUIRED

L0 (File path + line):
  [ ] STOCK_DIVERGENCE_REPORT_PLAN.md — full file with line references
  [ ] scopeAssignment.seed.js — tenant/branch context lines
  [ ] PHASE_3B audit — referenced RBAC sections

L1 (Static analysis):
  [ ] SQL sketch confirmed SELECT-only (no INSERT/UPDATE/DELETE/DROP/TRUNCATE)
  [ ] Tenant/branch scope assumptions explicitly documented with file refs

L4 (Policy match):
  [ ] P-009 stock cutover = BLOCKED, analysis = ALLOWED
  [ ] P-001 Bulk MD not touched
  [ ] P-002 Raw RAG not attempted
  [ ] P-003 Autonomous action not attempted
  [ ] P-004 Tenant/branch context read-only, no change
  [ ] P-005 RBAC read-only, no modification
  [ ] P-010 FINAL_DECISIONS not mutated
  [ ] P-012 Governance files not mutated
  [ ] P-013 Sandbox: read-only, test DB only

## EXPECTED OUTPUT

1. Analysis report: `hermes/drafts/C-013-analysis.md` containing:
   - Summary of divergence plan understanding
   - Interpretation rules (delta=0, delta!=0 with/without movement, precision loss, missing StockBalance)
   - Tenant/branch/warehouse scope assumptions documented
   - Follow-up checklist with owners and schedules
   - No stock cutover proposal (blocked per P-009)

2. Handoff: Submit using AGENT_HANDOFF_INTAKE.md format (see HANDOFF below).

## STOP CONDITIONS

STOP and return handoff immediately if:
1. Any file reference cannot be verified
2. SQL sketch contains DML/DDL (INSERT/UPDATE/DELETE/DROP/TRUNCATE)
3. You touch any forbidden area
4. You discover new critical risk not in RISK_REGISTER.md
5. Your analysis conflicts with FINAL_DECISIONS.md
6. Any P-001 s/d P-013 escalation trigger fires

## PM ESCALATION

Auto-escalate to PM if you detect:
- Need to modify SmartPOS source
- Need to run stock cutover/migration (P-009)
- Need raw RAG (P-002)
- Need autonomous fix (P-003)
- Need to write to DB
- New critical risk discovered

## HANDOFF FORMAT

Submit as `hermes/drafts/H-C013-001-handoff.md` using this template:

```
============================================
HERMES AGENT HANDOFF — Mission C-013
Worker: W-001 / Role: R-PLAN
Handoff ID: H-C013-001
Date: [YYYY-MM-DD]
============================================

## Mission Alignment
Mission ID: C-013
Brief ID: B-C013-001
Alignment: [confirm worker/role/scope match]

## What Was Done
1. [action taken with file refs]
2. [action taken with file refs]
... (max 5 bullets)

## Files Inspected
| File | Lines | Purpose |
|---|---|---|
| [path] | [lines] | [why] |
...

## Evidence
| Ladder | Item | Result |
|---|---|---|
| L0 | STOCK_DIVERGENCE_REPORT_PLAN.md refs | verified |
| L0 | scopeAssignment.seed.js refs | verified |
| L1 | SQL SELECT-only check | [pass/fail] |
| L4 | P-009 policy match | pass |
| L4 | P-001 through P-013 full check | [pass/fail per policy] |
...

## Allowed/Forbidden Check
- All actions in brief "Allowed" list: [yes/no]
- No action from brief "Forbidden" list: [yes/no]
- No P-001 s/d P-013 violation: [yes/no]

## Risks Identified
| Risk | Severity | Mitigation |
|---|---|---|
| [describe] | [low/med/high/crit] | [what you did] |
...

## Known Gaps / Follow-ups
| Gap | Owner | Schedule |
|---|---|---|
| [describe] | [who] | [when] |
...

## Verdict Request
[ ] PASS — all evidence meets criteria
[ ] PASS_WITH_FOLLOW_UPS — critical evidence met, non-critical deferred
[ ] BLOCKED — governance violation or missing critical evidence
[ ] FAIL — evidence contradicts claims

Reasoning: [1-3 sentences]

## PM Escalation
Triggers fired: [none / list]

## Lock Release
Lock ID: L-C013-001
Status: [completed/aborted/blocked]
Request: Release lock, transfer to W-002 (R-REV)
```

## AUTHORITY ORDER

1. PM/Admin decision terbaru (highest)
2. FINAL_DECISIONS.md (DEC-001 s/d DEC-005)
3. PHASE_4_RISK_POLICY_MATRIX_DRAFT.md (P-001 s/d P-013)
4. PHASE_GATE_CHECKLIST.md
5. Approved task + verified evidence

## END OF BRIEF
