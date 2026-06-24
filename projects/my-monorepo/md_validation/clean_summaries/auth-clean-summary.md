# Auth / Tenant Clean Summary Candidate

## Status

```txt
processed_reference_candidate
canonical_allowed: false
requires_pm_review: true
```

## Domain

```txt
auth_tenant
```

## Source Validation

| Source | Status |
|---|---|
| `T016_BATCH_1000_METADATA_TRIAL.md` | 74 files in auth domain (7.4% of corpus) |
| `BATCH_C_D_AUTHORITY_CLUSTER_REPORT.md` | Tier 1 (PM contracts), Tier 2 (middleware specs), Tier 5 (audit) |
| `PHASE_3B_BUSINESS_CONTROL_SURFACE_AUDIT.md` | Tenant/branch/RBAC baseline 23/23 PASS |
| `PHASE_4_RISK_POLICY_MATRIX_DRAFT.md` | P-004 (tenant/branch critical), P-005 (RBAC high) |

## Current Clean Understanding

```txt
tenantGuard (tenant.middleware.js) enforces tenant isolation at request level.
  - Superadmin: bypass all, optional X-Tenant-Id impersonation
  - Regular user: tenantId MUST be present (403 otherwise)
  - Multi-tenant owner: X-Tenant-Id header switching verified via ScopeAssignment

withWriteScope (withWriteScope.js) enforces branch write-scope.
  - Branch resolution: body > header > query > user.branchId
  - Cross-branch write: 403 BRANCH_OUT_OF_SCOPE
  - OWNER (NULL branchId): optional mode, tenant-wide write

UserRole table supports multi-role assignment per user.
ScopeAssignment table defines WHERE (tenant/branch scope).
Role.permissions (Json) defines WHAT (action permissions).
```

## Core Rules

```txt
1. Tenant isolation enforced by tenantGuard middleware at every request.
2. Branch write isolation enforced by withWriteScope middleware.
3. X-Tenant-Id header allows multi-tenant owner switching (verified via ScopeAssignment).
4. Superadmin bypass is intentional (LD-2), but must use Support Mode for tenant context.
5. Scope cache TTL = 5 minutes (S2.T8 intentional design).
6. Middleware order: authenticateAccessToken → tenantGuard → withReadScope → withWriteScope.
7. User without branchId for branch-scoped role is a DESIGN BUG (PM decision C-014).
```

## Current Conflict / Decision State

| Item | Status | Meaning |
|---|---|---|
| User.branchId nullable | INTENTIONAL | Superadmin + OWNER need NULL. Branch-scoped roles must not. |
| PrismaClient per X-Tenant-Id | LOW_RISK | New PrismaClient per header-switch request (no cache at verification layer). |
| Header UUID validation | MISSING | X-Tenant-Id accepted as raw string, no validation. |
| Asisten owner role | PLANNED | New role: tenant-wide scope (OWNER ScopeRole), limited permissions. Not yet seeded. |

## Allowed Use

```txt
- Read-only reasoning
- Tenant isolation audit
- Permission boundary validation
- PM decision preparation
- Citation-based task-specific retrieval
```

## Blocked Use

```txt
- Tenant isolation logic change without PM approval (P-004 critical)
- Scope middleware modification without 3B regression (P-005 high)
- User creation flow change without branchId enforcement fix
- Autonomous RBAC/scope fix (P-003 BLOCKED)
```
