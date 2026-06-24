# Multi-Tenant / Multi-Branch / Context Card Brief

## Status

```txt
processed_reference_candidate
```

## Verdict Rules

```txt
Read-only explanation: allowed_read_only
Context card UX plan: allowed_planning_only
Changing tenant/branch isolation: needs_pm_review or blocked
```

## Current Understanding

```txt
Hierarchy: Superadmin (tenantId=null) → Tenant Admin (branchId=null) → User (branch-scoped).
Superadmin: tenantId=null, branchId=null, bypass semua tenant/branch filter, manage tenant lifecycle.
Tenant Admin/Owner: tenantId wajib, branchId=null, bisa akses semua branch dalam tenant.
Regular User: tenantId+branchId wajib, hanya akses data di branch-nya.
Owner may have multiple tenants.
One tenant has one primary vertical focus.
Branch belongs to one tenant and follows tenant vertical.
Context card should appear only when context is ambiguous.
Active transaction/session pages should lock context until completed/cancelled.
Role definition: GLOBAL/shared across tenants. UserRole assignment: scoped per-tenant.
```

## Context Modes

```txt
singleTenantSingleBranch: no picker required
singleTenantMultiBranch: branch picker
multiTenantSingleBranch: tenant picker, branch auto-selected
multiTenantMultiBranch: tenant then branch picker or combined card
platformOnly: no tenant/branch card
supportModeTenant: audited tenant context, branch picker if module branch-scoped
```

## Citations

```txt
TENANT_CONCEPT.md
final_decision/TENANT_PLAN_VERTICAL_BOUNDARY_CONTRACT.md
final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md
md_validation/clean_summaries/rbac-security-clean-summary.md
```

## Hard Blocks

```txt
- no tenant isolation change
- no branch ownership semantics change
- no support-mode bypass
- no context switching inside active transaction without rule
- no tenantId null for non-superadmin users
```
