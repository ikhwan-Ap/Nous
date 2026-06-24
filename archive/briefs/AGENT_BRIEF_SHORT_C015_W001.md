============================================
HERMES AGENT BRIEF — Mission C-015
Brief ID: B-C015-001 (SHORT)
Worker: W-001 / Role: R-PLAN (Planner)
Date: 2026-06-06
Phase Gate: Phase 3 baseline PASS
Policy Guardrail: PHASE_4_RISK_POLICY_MATRIX_DRAFT.md (APPROVED_WITH_CONDITIONS)
Phase 4 Runtime: NOT_ENABLED
Mode: READ_ONLY / PLANNING ONLY
============================================

## PM COMMAND (verbatim)

PM decisions from C-014 RBAC audit. See `drafts/C-014-PM-DECISION.md`.

## YOUR ROLE

R-PLAN (Planner). Read-only analysis. Produce RBAC redesign spec.

## PM DECISIONS TO ANALYZE

1. ROLE NOT RIGID. Staff can be admin, admin can be waiter. Default role + owner manages permissions. Not accounting software style.

2. ASISTEN OWNER — new role. Tenant-wide scope, limited permissions. Only for: single-tenant multi-branch OR multi-tenant multi-branch. NOT for 1 tenant 1 branch.

3. USER CREATION BUG. User without branchId = design bug. Fix: enforce branch assignment at user creation.

4. PLAN TIER. Already valid. Check latest seeder for basic plan enforcement (1 tenant, 1 branch, limited users).

5. MODULEACCESS. Audit ModuleAccess enforcement at route level.

6. KDS. Need testing with kitchen user seed.

7. RESOURCE-LEVEL RBAC. Audit: who can void/adjust/approve/delete.

8. ALL LOW GAPS. Audit, mitigate, analyze. No smoke test discussion.

## FILES TO INSPECT (read-only)

1. `my-monorepo/apps/backend/prisma/seed/scopeAssignment.seed.js`
2. `my-monorepo/apps/backend/prisma/seed/demo.seed.js`
3. `my-monorepo/apps/backend/prisma/seed/role.seed.js`
4. `my-monorepo/apps/backend/prisma/schema.prisma` (User, Role, UserRole, ScopeAssignment, ModuleAccess, Plan, Subscription models)
5. `my-monorepo/apps/backend/src/modules/user/` (user creation route)
6. `hermes/drafts/C-014-rbac-audit.md` (existing 10 gaps)
7. `hermes/drafts/C-014-PM-DECISION.md` (PM decisions)

## SCOPE

A. ROLE DEFAULT DESIGN
   - Current: rigid ROLE_TO_SCOPE mapping (scopeAssignment.seed.js)
   - PM want: default role only, owner adds custom permissions
   - Analyze impact on ScopeAssignment, tenantGuard, withWriteScope

B. ASISTEN OWNER ROLE
   - Tenant-wide scope (like OWNER), limited permissions (unlike OWNER)
   - Only for multi-branch tenants (single-tenant multi-branch / multi-tenant multi-branch)
   - Analyze: what permissions? what scope? how enforced?

C. USER CREATION FLOW
   - Current: user can be created without branchId (data drift scenario)
   - PM want: branchId mandatory for branch-scoped roles
   - Analyze impact on seeder, API, migration

D. PLAN TIER ENFORCEMENT
   - Check schema.prisma Plan/Subscription models
   - Check demo.seed.js basic plan (retail_basic)
   - Verify restrictions: 1 tenant, 1 branch, limited users, limited modules

E. GAPS FROM C-014
   - ModuleAccess route enforcement (GAP-02)
   - KDS testing (GAP-03)
   - Resource-level RBAC (GAP-06): void/adjust/approve/delete per role
   - All LOW gaps: audit + mitigation notes

## ALLOWED / FORBIDDEN

Allowed: read all listed files, analyze, produce redesign spec
Forbidden: modify SmartPOS, run DB, raw RAG, autonomous fix, mutate governance, PII exposure

## EXPECTED OUTPUT

1. `hermes/drafts/C-015-rbac-redesign.md` with:
   - Role default design recommendation
   - Asisten owner spec (scope, permissions, conditions)
   - User creation flow fix recommendation
   - Plan tier enforcement verification
   - Gap resolution plan (consolidated from C-014)
   - No implementation. Planning only.

2. `hermes/drafts/H-C015-001-handoff.md`

## STOP CONDITIONS

STOP if: file not found, PII found, forbidden area touched, new critical risk

## END OF BRIEF
