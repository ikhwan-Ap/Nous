# RBAC / Security Clean Summary Candidate

## Status

```txt
processed_reference_candidate
canonical_allowed: false
requires_pm_review: true
```

## Domain

```txt
rbac_security
```

## Source Validation

| Source | Status |
|---|---|
| `md_validation/validation_reports/rbac-security-validation.md` | MATCH_WITH_HIGH_RISK_BLOCKS |
| `registry_split/domains/rbac-security.yaml` | task_specific_only |
| `DOMAIN_REGISTRY_VALIDATION_STOCK_RBAC_PAYMENT.md` | PASS_WITH_HIGH_RISK_BLOCKS |

## Current Clean Understanding

```txt
Tenant isolation and permission boundaries are critical source-of-truth areas.
Platform, support-mode, owner, admin/staff/cashier contexts must remain separated.
Sidebar visibility is UX only; backend/data-scope enforcement remains authority.
Permission checks must match action, tenant/branch scope, and module boundary.
```

## Core Rules

```txt
1. Superadmin without Support Mode must not access tenant operational data.
2. Support Mode is audited tenant context, not platform bypass.
3. Owner/admin/staff/cashier stay inside tenant/branch scope.
4. Page guard, API guard, and data filters must align.
5. Permission semantics cannot be changed automatically.
```

## Current Conflict / Decision State

| Item | Status | Meaning |
|---|---|---|
| C-014 serviceOrder permission | OPEN | PATCH status/addons use create; expected update permission. |
| ADR-001 Tenant hierarchy | accepted | Superadmin → Tenant → Branch → User hierarchy locked. |
| Permission matrix | draft / needs PM approval | Useful evidence, not canonical final by itself. |

## Allowed Use

```txt
- Read-only reasoning
- Permission boundary audit
- Tenant isolation validation
- PM decision preparation
- Citation-based task-specific retrieval
```

## Blocked Use

```txt
- Permission semantics change
- Tenant isolation change
- Role matrix canonicalization
- RBAC auto-fix
- Schema migration
- Production authorization change
```

## Required Before Promotion

```txt
1. PM reviews permission matrix and C-014.
2. Any permission rename/change gets explicit PM decision.
3. Code reality is verified for affected routes/services.
4. Security-sensitive changes stay gated.
```

## Verdict

```txt
SAFE_AS_PROCESSED_REFERENCE_CANDIDATE_ONLY
```
