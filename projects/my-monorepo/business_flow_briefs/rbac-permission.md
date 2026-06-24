# RBAC / Permission Brief

## Status

```txt
processed_reference_candidate
```

## Verdict Rules

```txt
Role/permission changes: needs_pm_review
Cashier delete role/RBAC: blocked
Read-only permission audit: allowed_read_only
```

## Current Understanding

```txt
Role definition: GLOBAL / shared across tenants.
UserRole assignment: scoped per-tenant.
RBAC controls role actions, permission gates, sidebar visibility, page guard, API guard, and data scope.
Cashier is operational role and must not access Roles, Module Access, Users management, Settings, Platform, Plans, or Add-ons.
Backend permission/data scope is authority; sidebar is UX only.
Cashier BOLEH: dashboard(R), branch(R), pos(CRU), inventory(R), customer(R), cashierSession(CRU), kds(R), serviceOrder(CRU), table(R), tableSession(CRU).
Cashier TIDAK BOLEH: settings, tenants, user, role, moduleAccess, accounting, purchaseOrder, paymentGateway, paymentMethod, reports, supplier, banner, activityLog, shift.
```

## Permission Matrix

```txt
Resource | superadmin | owner | admin | cashier | kitchen | staff | viewer
dashboard | R | R | R | R | R | R | R
settings | RU | RU | RU | - | - | - | -
tenants | * | RU | - | - | - | - | -
user | * | CRU(D) | CRU | - | - | - | -
role | * | * | * | - | - | - | -
branch | * | * | * | R | R | R | R
moduleAccess | RU | RU | RU | - | - | - | -
pos | * | * | * | CRU | - | - | R
inventory | * | * | * | R | - | R | R
customer | * | * | * | R | - | R | R
accounting | * | * | * | - | - | - | R
cashierSession | CRUJ | CRUJ | CRUJ | CRU | - | - | R
kds | RU | RU | RU | R | RU | - | R
serviceOrder | * | * | * | CRU | - | - | R
table | CRU | CRU | CRU | R | - | - | R
tableSession | CRU | CRU | CRU | CRU | - | - | R
paymentGateway | * | * | * | - | - | - | -
paymentMethod | * | * | * | R | - | - | -
reports | R+export | R+export | R+export | - | - | - | R
```

## Citations

```txt
TENANT_CONCEPT.md (R8: Role global, UserRole assignment per-tenant)
final_agent/project/state/PERMISSION_MATRIX.md
final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md
registry_split/domains/rbac-security.yaml
md_validation/clean_summaries/rbac-security-clean-summary.md
```

## Hard Blocks

```txt
- no permission semantics change
- no tenant isolation change
- no RBAC auto-fix
- no role matrix canonicalization without PM
- no cashier access to Roles/Users/Settings/Module Access
```
