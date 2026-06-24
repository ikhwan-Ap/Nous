============================================
HERMES AGENT BRIEF — Mission C-014
Brief ID: B-C014-001 (SHORT)
Worker: W-001 / Role: R-PLAN (Planner)
Date: 2026-06-06
Phase Gate: Phase 3 baseline PASS
Policy Guardrail: PHASE_4_RISK_POLICY_MATRIX_DRAFT.md (APPROVED_WITH_CONDITIONS)
Phase 4 Runtime: NOT_ENABLED
Mode: READ_ONLY / PLANNING ONLY
============================================

## PM COMMAND (verbatim)

"Hermes, prepare agents for c-014 RBAC deep-dive audit."

## YOUR ROLE

R-PLAN (Planner). Read-only analysis. No execution. No code change.
Produce an RBAC deep-dive audit analysis and handoff.

## FILES TO INSPECT (read-only)

1. `my-monorepo/apps/backend/prisma/seed/scopeAssignment.seed.js` (full file, role→scope mapping)
2. `my-monorepo/apps/backend/src/middlewares/tenant.middleware.js` (tenant context + multi-tenant switching)
3. `my-monorepo/apps/backend/src/middlewares/withWriteScope.js` (branch write-scope guard)
4. `hermes/projects/my-monorepo/PHASE_3B_BUSINESS_CONTROL_SURFACE_AUDIT.md` (RBAC baseline, 23/23 PASS)
5. `my-monorepo/apps/backend/prisma/seed/demo.seed.js` (seed matrix — structure only, do NOT expose raw credentials/PII)

## SCOPE — Deep-Dive Checklist

Analyze the following RBAC dimensions:

A. ROLE MAPPING
   - Map all role slugs → scopeRole from scopeAssignment.seed.js (OWNER, ADMIN_BRANCH, CASHIER, KDS, SPV, SUPERADMIN)
   - Identify branch-scoped vs tenant-scoped roles
   - Note LD-2 superadmin exclusion

B. TENANT CONTEXT
   - How does tenant.middleware.js enforce tenant isolation?
   - How does x-tenant-id header switching work for multi-tenant owners?
   - Is tenant context injected into every request?

C. BRANCH WRITE-SCOPE
   - How does withWriteScope.js prevent cross-branch writes?
   - What HTTP status code is returned on violation?
   - Which modules use withWriteScope?

D. DATA ISOLATION PATTERNS
   - Owner vs Cashier vs Superadmin data visibility
   - Cross-tenant multi-owner (dual.owner) scenario
   - Branch-limited cashier (dewi.kasir) scenario
   - Data drift (NULL branchId for branch-scoped roles)

E. GAP ANALYSIS
   - What RBAC dimension was NOT covered in 3B baseline?
   - Are there permission-level checks beyond scope-level checks?
   - Is there module-level RBAC (e.g., kitchen can only access KDS module)?
   - Is there plan-tier RBAC (e.g., basic plan cannot access certain modules)?

## ALLOWED ACTIONS

- Read all 5 listed files (read-only, no DB connection)
- Analyze RBAC patterns, role mapping, scope isolation
- Document findings with file path + line references
- Generate RBAC audit report in `hermes/drafts/C-014-rbac-audit.md`
- Generate follow-up checklist

## FORBIDDEN ACTIONS

- Modify SmartPOS source code
- Run DB command (any)
- Run migration/seed/cutover
- Raw RAG / vector indexing (P-002 BLOCKED)
- Autonomous execution / auto-fix (P-003 BLOCKED)
- Mutate FINAL_DECISIONS.md (P-010 PM ONLY)
- Mutate governance files (P-011/P-012)
- Access PII/customer data from seed files
- Execute SQL against any database

## EVIDENCE REQUIRED

L0 (File path + line):
  [ ] scopeAssignment.seed.js — full file with line references
  [ ] tenant.middleware.js — relevant sections with line references
  [ ] withWriteScope.js — relevant sections with line references
  [ ] PHASE_3B_BUSINESS_CONTROL_SURFACE_AUDIT.md — RBAC baseline sections
  [ ] demo.seed.js — seed matrix structure (no PII exposure)

L1 (Static analysis):
  [ ] Role→scope mapping table derived from code
  [ ] Tenant isolation pattern documented
  [ ] Branch write-scope guard pattern documented
  [ ] Gap analysis vs 3B baseline

L4 (Policy match):
  [ ] P-005 RBAC change: read-only analysis only, no modification
  [ ] P-004 Tenant/branch context: read-only only
  [ ] P-001 Bulk MD: not touched
  [ ] P-002 Raw RAG: not attempted
  [ ] P-003 Autonomous action: not attempted
  [ ] P-008 Notification/PII: no PII exposed
  [ ] P-010/012 Governance: not mutated
  [ ] P-013 Sandbox: read-only, test DB only

## EXPECTED OUTPUT

1. RBAC deep-dive audit: `hermes/drafts/C-014-rbac-audit.md` containing:
   - Role mapping table
   - Tenant context isolation analysis
   - Branch write-scope analysis
   - Data isolation patterns (per seed scenario)
   - Gap analysis (what 3B missed or deferred)
   - Follow-up checklist with owners and schedules
   - No RBAC modification proposal

2. Handoff: Submit using same H-C013-001 template format as:
   `hermes/drafts/H-C014-001-handoff.md`

## STOP CONDITIONS

STOP if:
1. Any file cannot be verified
2. You discover exposed credentials/PII/tokens in seed file (summarize structure only)
3. You touch any forbidden area
4. New critical risk discovered
5. Analysis conflicts with FINAL_DECISIONS.md

## HANDOFF TEMPLATE

Use standard AGENT_HANDOFF_INTAKE.md format (same as C-013).
Mission alignment, what was done, files inspected, evidence ladder,
allowed/forbidden check, risks, gaps/follow-ups, verdict request,
PM escalation, lock release.

## AUTHORITY ORDER

1. PM/Admin decision terbaru
2. FINAL_DECISIONS.md (DEC-001 s/d DEC-005)
3. PHASE_4_RISK_POLICY_MATRIX_DRAFT.md (P-001 s/d P-013)
4. PHASE_GATE_CHECKLIST.md
5. Approved task + verified evidence

## END OF BRIEF
