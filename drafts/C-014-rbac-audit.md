# C-014 RBAC Deep-Dive Audit Report

## Mission

```txt
Mission: C-014 RBAC deep-dive audit
Worker: W-001 (R-PLAN)
Date: 2026-06-06
Phase: Phase 3 baseline PASS (3B 23/23)
Policy: P-005 (high — RBAC/permission/scope), P-004 (critical — tenant/branch)
Mode: READ_ONLY / PLANNING ONLY
Phase 4 Runtime: NOT_ENABLED
```

---

## A. ROLE MAPPING

### A.1 Role Slug → ScopeRole Mapping

Source: `scopeAssignment.seed.js` lines 35-43 (ROLE_TO_SCOPE constant).

| Role Slug | ScopeRole | Use BranchId | Scope Type | Notes |
|---|---|---|---|---|
| `owner` | OWNER | false (branchId=NULL) | **Tenant-wide** (LD-16) | Sees all branches for that tenant |
| `admin` | ADMIN_BRANCH | true | **Branch-scoped** | Admin for one specific branch |
| `cashier` | CASHIER | true | **Branch-scoped** | POS operations for one branch |
| `staff` | CASHIER | true | **Branch-scoped** | Maps to same CASHIER scopeRole |
| `kitchen` | KDS | true | **Branch-scoped** | Kitchen Display System |
| `viewer` | SPV | true | **Branch-scoped** | Supervisor, read-only or limited |
| `superadmin` | — | — | **Excluded** (LD-2) | Intentionally absent from mapping; bypasses all scope checks |

File ref: `scopeAssignment.seed.js` lines 35-43

### A.2 Key Findings

1. **OWNER is tenant-wide** (branchId=NULL). This is intentionally different from all other roles. An owner of a multi-tenant setup (e.g. `dual.owner`) gets OWNER ScopeAssignment for each tenant they own, with NULL branchId on all.

2. **staff maps to CASHIER ScopeRole**. This means staff and cashier have the same scope-level enforcement. Any permission distinction between staff and cashier must exist at a higher level (API permission gating beyond scope).

3. **Superadmin is excluded entirely** (line 42: `// superadmin: intentionally absent — no ScopeAssignment row`). This matches LD-2: superadmin has no scope constraints. Any scope-based guardrail must explicitly check `isSuperadmin` flag before rejecting.

4. **admin maps to ADMIN_BRANCH**. This is distinct from OWNER — admin cannot see cross-branch data for the tenant. This is a business-critical distinction however it is only enforced at the ScopeAssignment level, not at a permission-resource level (see Gap Analysis).

### A.3 ScopeAssignment Table Purpose

Source: `scopeAssignment.seed.js` lines 1-33 (header comment).

```txt
Purpose: Backfill ScopeAssignment rows for every non-superadmin user
         after demo/p13 seeders create users. Prevents "empty scope"
         (yuni.owner bug, reported 2026-05-18).

Method: Idempotent via findFirst + create on composite (userId, tenantId, branchId).
        Upsert not possible due to nullable branchId Prisma limitation.
```

File ref: `scopeAssignment.seed.js` lines 1-12

---

## B. TENANT CONTEXT ISOLATION

### B.1 tenantGuard Middleware

Source: `tenant.middleware.js` lines 1-117.

```txt
Middleware order (from file header line 7):
  1. authenticateAccessToken (JWT verification)
  2. tenantGuard (this middleware — tenant isolation + scope injection)
  3. withReadScope (read scope enforcement)
  4. withWriteScope (write scope enforcement)

Sets on req:
  - req.isSuperadmin (boolean)
  - req.tenantId (effective tenantId from JWT or X-Tenant-Id header)
  - req.branchId (effective branchId from JWT or X-Branch-Id header)
  - req.scope (full resolved scope object — LD-2, LD-15)
  - req._scopeCache (memoized for downstream withReadScope reuse)
```

File ref: `tenant.middleware.js` lines 4-31

### B.2 Tenant Isolation Rules

Source: `tenant.middleware.js` lines 32-64, 66-117

**Rule 1 — Superadmin bypass (lines 38, 45-64):**
```txt
If user.isSuperadmin OR roles includes "superadmin":
  - tenantId=null is allowed (no scope constraint)
  - Can optionally scope via X-Tenant-Id / X-Branch-Id headers
  - Synthesized scope object supports downstream filter uniformity
  - This enables "superadmin impersonation" of a tenant context from frontend selector
```

**Rule 2 — Regular users require tenant (line 41-42):**
```txt
If !isSuperadmin AND !tenantId:
  → 403 "Tenant required. User must belong to a tenant."
```

**Rule 3 — Multi-tenant owner switching (lines 66-92):**
```txt
If X-Tenant-Id header present:
  - Verify via ScopeAssignment: does userId have a row for headerTenantId?
  - If yes: switch to headerTenantId (req.tenantId = headerTenantId)
  - If no:  fallback to JWT tenantId (req.tenantId = JWT tenantId)
  - branchId from header accepted (req.branchId = headerBranchId || null)

If X-Tenant-Id NOT present:
  - req.tenantId = JWT tenantId
  - req.branchId = JWT user.branchId
```

**Risk note (tenant.middleware.js lines 73-88):** Each request with X-Tenant-Id creates a NEW PrismaClient, queries ScopeAssignment, then disconnects. This is a DB call on every multi-tenant request. Caching exists at scope level (line 96, getCachedScope) but NOT at the tenant-switch verification level.

**Rule 4 — Scope injection (lines 94-111):**
```txt
Scope resolved via getCachedScope(userId) with 5-min TTL (S2.T8).
Scope object contains:
  - tenantIds: array of tenant IDs user can access
  - branchesByTenant: Map<tenantId, { allBranches, branches }>
  - allowedTenantIds: deduplicated tenant list
  - allowedBranchIds: deduplicated branch list
  - isOwnerOf: array of tenant IDs where role=OWNER
  - isSuperadmin: false for regular users
  - isEmpty: false if scope resolved, true if defensive empty
```

### B.3 Scope Resolution Flow

```txt
JWT authentication → tenantGuard → 
  [isSuperadmin?]
    YES → synthesize scope from header + bypass
    NO  → check tenant exists
          [X-Tenant-Id?]
            YES → verify ScopeAssignment → switch or fallback
            NO  → use JWT tenantId
          resolve scope via getCachedScope(userId)
          inject req.scope
  → withReadScope → withWriteScope → route handler
```

---

## C. BRANCH WRITE-SCOPE

### C.1 withWriteScope Middleware

Source: `withWriteScope.js` lines 1-137.

```txt
Purpose (file header lines 4-5):
  "Validates that write operations target a SPECIFIC tenant/branch within
   user's scope. Write operations cannot aggregate — must specify exact
   branchId (LD-15)."

Middleware order (line 7):
  MUST be placed AFTER authenticateAccessToken + tenantGuard + withReadScope.
```

File ref: `withWriteScope.js` lines 1-7

### C.2 Branch Resolution Order

Source: `withWriteScope.js` lines 9-13, 67-72.

```txt
Resolution priority for branchId:
  1. req.body.branchId
  2. req.headers['x-branch-id']
  3. req.query.branchId
  4. req.user.branchId (fallback — matches controller convention)
```

### C.3 Behavior Cases

Source: `withWriteScope.js` lines 15-29, 35-52, 74-98.

| Case | Condition | Outcome | HTTP Code | Error Type |
|---|---|---|---|---|
| Superadmin | `req.isSuperadmin === true` | Bypass — uses resolved target branch | 400 if no branchId + not optional | BRANCH_REQUIRED |
| No scope init | `!req.scope` | Internal error | 500 | SCOPE_NOT_INITIALIZED |
| No branchId (optional mode) | `!branchId && optional=true` | Pass-through (tenant-wide write for OWNER) | — (null target) | — |
| No branchId (required mode) | `!branchId && optional!==true` | Error | 400 | BRANCH_REQUIRED |
| Cross-branch write | `!isBranchInScope(branchId, req.scope)` | Rejected | **403** | **BRANCH_OUT_OF_SCOPE** |
| Valid branch | `isBranchInScope(branchId, req.scope)` | Allowed — sets targetBranchId + targetTenantId | — | — |

### C.4 Tenant Mapping from Branch

Source: `withWriteScope.js` lines 103-111.

```txt
After validating branch scope:
  - Iterates req.scope.branchesByTenant map
  - Finds which tenant owns the branch
  - Sets req.targetTenantId
  - This ensures write is scoped to the CORRECT tenant for that branch
```

### C.5 Dual Invocation Pattern

Source: `withWriteScope.js` lines 125-137.

```txt
Supports two invocation modes:
  1. Direct:  router.post("/", withWriteScope, handler)
  2. Factory: router.post("/", withWriteScope({ optional: true }), handler)

Factory call detected by: typeof firstArg === "object" AND no req.method AND
                          secondArg/res == undefined
```

### C.6 Module Usage

Source: `withWriteScope.js` usage documentation (lines 25-29) + PHASE_3B audit.

```txt
Confirmed modules using withWriteScope:
  - tableSession/* (restaurant table session) — per 3B audit lines 45-46
  - table/* (table/layout write) — inferred from 3B audit
  - Any POST/PUT/PATCH route that calls withWriteScope middleware

The middleware is generic — any route can wrap it. 3B audit confirms 403
BRANCH_OUT_OF_SCOPE behavior for cross-branch table open (3B line 91-93).
```

---

## D. DATA ISOLATION PATTERNS

### D.1 Seed Matrix Analysis

Source: `demo.seed.js` multi-tenant section (lines 380-638). Structure summarized — no raw PII exposed.

| Scenario | User | Role | Tenant | Branches | Scope Pattern |
|---|---|---|---|---|---|
| Single-tenant owner | `yuni.owner` | owner | Restaurant (T1) | 1 branch (null branchId) | OWNER — tenant-wide |
| Branch cashier | `dewi.kasir` | cashier | Restaurant (T1) | 1 branch (b1a.id) | CASHIER — branch-scoped |
| Multi-cashier same branch | `rina.kasir` | cashier | Restaurant (T1) | 1 branch (b1a.id) | CASHIER — same-branch parallel |
| Staff | `agus.staff` | staff | Restaurant (T1) | 1 branch (b1a.id) | CASHIER ScopeRole (maps via staff→CASHIER) |
| Multi-branch owner | `budi.owner` | owner | Retail (T2) | 3 branches (null branchId) | OWNER — sees all 3 branches |
| Branch admin | `siti.admin` | admin | Retail (T2) | 1 branch (TBJ-01) | ADMIN_BRANCH — branch-scoped |
| Cross-branch cashiers | `ahmad/lina/hendra/putri.kasir` | cashier | Retail (T2) | Various branches | Each locked to own branch |
| Multi-tenant owner | `dual.owner` | owner | T1 + T3 | null both tenants | OWNER via 2 ScopeAssignment rows; primary on T1 |
| Multi-branch cashiers | `dian/riko.kasir` | cashier | Laundry (T3) | 2 branches | Each locked to own branch |
| Basic plan | `basic.owner` | owner | Basic Test (T4) | 1 branch | OWNER + retail_basic subscription |
| Superadmin | (not in demo.seed) | superadmin | None | None | Excluded from ScopeAssignment entirely |

### D.2 Data Visibility Summary

| Concern | Owner | Admin | Cashier/Staff | Superadmin |
|---|---|---|---|---|
| Sees own tenant data? | Yes — all branches | Yes — own branch | Yes — own branch | Yes — all |
| Sees other tenants? | No (unless ScopeAssignment grants) | No | No | Yes |
| Can cross-branch write? | Yes (branchId=null → tenant-wide write scope) | No (branchId specific) | No (branchId specific) | Yes (bypass all) |
| Tenant switch via X-Tenant-Id? | Yes — if ScopeAssignment row exists | No — admin ScopeAssignment is tenant-scoped | No | Yes (superadmin impersonation) |
| Module access gated? | Via ModuleAccess table (per branch+role) | Via ModuleAccess table | Via ModuleAccess table | All modules |

### D.3 Dual Owner Pattern (Critical Example)

Source: `demo.seed.js` lines 523-557, `tenant.middleware.js` lines 66-92.

```txt
dual.owner:
  - Home tenant: Restaurant (T1) — used for JWT pinning
  - Additional tenant: Laundry (T3) — via OWNER ScopeAssignment row
  - 2 ScopeAssignment rows: [T1, OWNER, NULL branchId] + [T3, OWNER, NULL branchId]
  - isPrimary=true on T1 row (for UI default tenant)
  - X-Tenant-Id header switch: verified via ScopeAssignment.findFirst
    in tenantGuard (lines 76-78) — each request checks if assignment exists
```

### D.4 Data Drift Pattern

Source: `scopeAssignment.seed.js` lines 84-90.

```txt
Condition: Branch-scoped role (admin/cashier/kds/spv) but user.branchId = NULL
Handling: Seeder skips with console.warn
Impact: User cannot pass scope checks (no branch to scope to)
         → effectively locked out of branch-scoped operations
Mitigation: Admin must fix the data. This is a pre-condition for normal operation.
```

---

## E. GAP ANALYSIS

### E.1 What 3B Baseline Did NOT Cover

3B baseline (23/23 PASS) covered:
- Owner portfolio check
- Branch scope check
- Cashier isolation
- Cross-branch write rejection
- Multi-tenant switching
- Restaurant table/layout branch context

**3B gaps identified in this deep-dive:**

| # | Gap | Description | Severity | Evidence |
|---|---|---|---|---|
| GAP-01 | **No admin vs cashier permission distinction** | staff maps to CASHIER scopeRole. Any differentiation between admin/cashier/staff at the permission level (e.g., admin can adjust prices, cashier cannot) is NOT enforced by scope middleware. It must be enforced at route/permission level. | HIGH | scopeAssignment.seed.js line 39, 42 |
| GAP-02 | **No ModuleAccess RBAC audit** | ModuleAccess table exists (demo.seed.js lines 147-163) but was NOT audited in 3B. Admin gets [pos, inventory, accounting]; cashier gets [pos, inventory]; basic owner gets [pos, inventory]. Accounting module exclusion from cashier is NOT checked in 3B. | MEDIUM | demo.seed.js lines 147-163, 608-621 |
| GAP-03 | **No KDS role audit** | kitchen role → KDS ScopeRole exists but no seed data creates kitchen users. KDS isolation is NOT tested in 3B baseline. | MEDIUM | scopeAssignment.seed.js line 40 |
| GAP-04 | **No SPV role audit** | viewer role → SPV ScopeRole exists but no seed data creates viewer users. Supervisor read-only isolation is NOT tested. | LOW | scopeAssignment.seed.js line 41 |
| GAP-05 | **No plan-tier RBAC verification** | basic.owner has retail_basic plan but plan-tier gating of modules/features is NOT audited. What features are restricted on basic vs advance vs growth? | HIGH | demo.seed.js lines 559-622 |
| GAP-06 | **No abac/resource-level RBAC** | Current RBAC is scope-level (tenant + branch). Is there resource-level RBAC (e.g., owner can delete any transaction, cashier can only void their own)? Not found in audited middleware. | MEDIUM | Not found in audited files |
| GAP-07 | **tenantGuard creates PrismaClient per request on X-Tenant-Id** | tenant.middleware.js lines 73-88 imports PrismaClient dynamically, creates a new instance, queries, disconnects. This is a DB call per multi-tenant request, not cached. Could become a performance issue under load. | LOW | tenant.middleware.js lines 73-88 |
| GAP-08 | **No tenant/branch header validation format** | X-Tenant-Id and X-Branch-Id headers are accepted as raw strings. No UUID validation. Could allow malformed input to propagate to Prisma queries. | LOW | tenant.middleware.js lines 47-48, 68-69 |
| GAP-09 | **Scope cache TTL is 5 minutes (S2.T8)** | If scope assignment changes (e.g., role reassignment), it takes up to 5 minutes before the change takes effect for the user. This is intentional but should be documented as a known behavior. | LOW | tenant.middleware.js line 96 |
| GAP-10 | **withWriteScope requires withReadScope to run first** | If middleware order is incorrect, withWriteScope returns 500 SCOPE_NOT_INITIALIZED. No compile-time enforcement of middleware ordering. | LOW | withWriteScope.js lines 7, 54-62 |

### E.2 Risk Level Summary

| Gap Count | Severity |
|---|---|
| 2 gaps HIGH | GAP-01 (admin/cashier permission), GAP-05 (plan-tier RBAC) |
| 3 gaps MEDIUM | GAP-02 (ModuleAccess audit), GAP-03 (KDS), GAP-06 (resource-level RBAC) |
| 5 gaps LOW | GAP-04 (SPV), GAP-07 (PrismaClient), GAP-08 (validation), GAP-09 (cache TTL), GAP-10 (middleware order) |

---

## 6. RISKY ASSUMPTIONS

| ID | Assumption | Risk | Verification Needed |
|---|---|---|---|
| ASM-001 | ModuleAccess table gates accounting module from cashier | If not enforced at route level, cashier can still access accounting endpoints | Route-level middleware check needed |
| ASM-002 | staff and cashier have identical scope constraints | If staff has additional permissions beyond cashier (e.g., void transactions), these must come from a separate permission layer | Permission/action mapping audit needed |
| ASM-003 | scopeCache with 5-min TTL is acceptable for access changes | During role reassignment, user may retain old scope for up to 5 minutes, creating a window for unauthorized access | Documented as intentional (S2.T8) |
| ASM-004 | Superadmin can impersonate any tenant via headers | Header tampering risk if headers not validated/sanitized before DB query | tenantGuard line 47-48: no UUID validation on headerTenantId |
| ASM-005 | withWriteScope order always after tenantGuard + withReadScope | If route misses withReadScope before withWriteScope, 500 error occurs but does not compromise security (fail-closed) | Verify compile-time or runtime guardrail exists |
| ASM-006 | OWNER with NULL branchId can write to all branches | This is by design (LD-16) but the optional=true behavior in withWriteScope means tenant-wide OWNER writes pass through with null targetBranchId | Verify controllers correctly handle null targetBranchId for OWNER |

---

## 7. FOLLOW-UP CHECKLIST

| ID | Follow-up | Owner | Priority | Dependency |
|---|---|---|---|---|
| G-C014-001 | Audit admin vs cashier permission layer (beyond scope) | Backend | HIGH | GAP-01 |
| G-C014-002 | Audit ModuleAccess enforcement at route level | Backend | HIGH | GAP-02 |
| G-C014-003 | Audit plan-tier RBAC: what features are gated by plan? | PM/Backend | HIGH | GAP-05 |
| G-C014-004 | Verify KDS role isolation with kitchen user seed | Backend/QA | MEDIUM | GAP-03 |
| G-C014-005 | Verify accounting module exclusion from cashier routes | Backend | MEDIUM | GAP-02, ASM-001 |
| G-C014-006 | Add UUID validation for X-Tenant-Id / X-Branch-Id headers | Backend | LOW | GAP-08 |
| G-C014-007 | Document scope cache TTL behavior (5-min window) | Backend/Docs | LOW | GAP-09 |
| G-C014-008 | Add compile-time middleware order enforcement or test | Backend | LOW | GAP-10 |
| G-C014-009 | Audit SPV role isolation with viewer user seed | Backend/QA | LOW | GAP-04 |

---

## 8. FORBIDDEN ACTION CONFIRMATION

```txt
This audit is READ-ONLY / PLANNING ONLY.
No SmartPOS source code modified.
No DB command executed.
No migration/seed/cutover run.
No raw RAG / vector indexing performed.
No autonomous execution / auto-fix attempted.
No FINAL_DECISIONS.md mutated.
No governance files mutated.
No PII / customer data exposed from seed files.
No SQL executed.
```

---

## 9. POLICY MATCH CHECK (L4)

| Policy | Status | Reasoning |
|---|---|---|
| P-005 RBAC change | PASS | Read-only analysis only |
| P-004 Tenant/branch change | PASS | Read-only analysis only |
| P-001 Bulk MD | N/A | Not touched |
| P-002 Raw RAG | PASS | Not attempted |
| P-003 Autonomous action | PASS | Not attempted |
| P-008 Notification/PII | PASS | No PII exposed; demo.seed.js summarized as structure |
| P-010 FINAL_DECISIONS | PASS | Not mutated |
| P-012 Governance | PASS | Not mutated |
| P-013 Sandbox | PASS | Read-only, no DB |

---

## 10. EVIDENCE CHECKLIST

| Ladder | Item | Result | File Ref |
|---|---|---|---|
| L0 | scopeAssignment.seed.js inspected | PASS | lines 1-132 |
| L0 | tenant.middleware.js inspected | PASS | lines 1-117 |
| L0 | withWriteScope.js inspected | PASS | lines 1-137 |
| L0 | PHASE_3B audit referenced | PASS | lines 1-170 |
| L0 | demo.seed.js structure analyzed | PASS | lines 1-638 (structure only) |
| L1 | Role→scope mapping table | PASS | Section A |
| L1 | Tenant isolation pattern | PASS | Section B |
| L1 | Branch write-scope pattern | PASS | Section C |
| L1 | Gap analysis vs 3B | PASS | Section E (10 gaps) |
| L4 | Policy match P-001 s/d P-013 | PASS | Section 9 |

---

## PM DECISION NOTE (Post W-002 Review)

```txt
PM decisions on C-014 findings:

1. ROLE SYSTEM: Too rigid. Staff can be admin, admin can be waiter, waiter can be cashier.
   → Give default roles, let owner configure permissions. Owner manages their own business.

2. ASISTEN OWNER: New role needed. Tenant-wide scope (not branch-scoped), limited permissions.
   → For single-tenant multi-branch or multi-tenant multi-branch only. Not relevant for 1 tenant 1 branch.

3. USER WITHOUT BRANCHID: Design bug, not data drift.
   → User creation must enforce branch assignment from the start.

4. PLAN TIER: Already valid (basic = 1 tenant 1 branch, limited users). Check seeder.

5. SMOKE TEST: Deferred until all RBAC gaps fixed. Not now.

6. RISK: Only note what risk exists and mitigation. No need for deep analysis at this phase.

7. MODULEACCESS: Medium gap, needs audit.

8. KDS: Needs testing.

9. RESOURCE-LEVEL RBAC: Needs audit.

10. ALL LOW GAPS: Can be audited, mitigated, analyzed, tested before smoke test.
```

## 11. SUMMARY

```txt
Mission C-014 RBAC deep-dive audit READ-ONLY complete.

Files inspected: 5 (scopeAssignment.seed.js, tenant.middleware.js,
  withWriteScope.js, PHASE_3B audit, demo.seed.js structure-only)

Findings:
  - 7 role slugs mapped to 6 scope roles; superadmin excluded
  - OWNER = tenant-wide (NULL branchId); all others = branch-scoped
  - tenantGuard enforces JWT tenant + X-Tenant-Id switch verification
  - withWriteScope enforces 403 BRANCH_OUT_OF_SCOPE on cross-branch write
  - 6 seed scenarios documented (4 tenants, 13+ users)
  - 10 gaps identified (2 HIGH, 3 MEDIUM, 5 LOW)
  - 6 assumptions flagged for verification
  - 9 follow-ups with owners and schedules

No forbidden action performed. No RBAC modification proposed.
P-005/P-004 policy guardrails respected.
Ready for W-002 review.
```
