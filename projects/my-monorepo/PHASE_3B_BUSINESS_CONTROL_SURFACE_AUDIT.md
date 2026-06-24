# Phase 3B Business Control Surface Audit — Tenant/Branch/RBAC

## Scope

Risk-based runtime audit untuk control surface SmartPOS yang paling mudah terlihat sebagai UI kecil tapi berdampak ke flow bisnis besar: tenant context, branch context, owner portfolio, cashier scope, dan restaurant table/layout data.

## Mode

```txt
phase=PHASE_3B_BUSINESS_CONTROL_SURFACE_AUDIT
runtime_api=true
sample_based=true
raw_rag=blocked
autonomous_fix=blocked
autonomous_action=blocked
smartpos_code_change=none
```

## Why This Exists

Header dropdown atau selector card bukan sekadar tampilan. Untuk SmartPOS SaaS, perubahan kecil pada control tenant/branch dapat berdampak ke:

```txt
- single-tenant single-branch owner
- single-tenant multi-branch owner
- multi-tenant owner
- branch-limited cashier/staff
- module-level data isolation
- RBAC visibility
- stale cache/state saat pindah tenant/branch
```

Phase 3B tidak mengaudit seluruh SmartPOS. Phase 3B membuktikan sample high-risk yang menjadi baseline sebelum Hermes boleh naik ke risk policy/Phase 4.

## Evidence Sources

| Source | Role |
|---|---|
| `apps/backend/prisma/seed/demo.seed.js` | Seed matrix tenant/branch/user demo |
| `apps/backend/prisma/seed/scopeAssignment.seed.js` | OWNER/cashier scope assignment rules |
| `apps/backend/src/middlewares/tenant.middleware.js` | Tenant context and multi-tenant owner header switching |
| `apps/backend/src/middlewares/withWriteScope.js` | Branch write-scope guard |
| `apps/backend/src/modules/user/user.repository.js` | `/users/me/tenants` owner portfolio source |
| `apps/backend/src/modules/branch/branch.service.js` | `/branches` branch scope filtering |
| `apps/backend/src/modules/tableSession/*` | Restaurant table session branch guard |
| `apps/backend/src/modules/table/*` | Restaurant table/layout branch data |
| `projects/my-monorepo/test/phase3b-business-control-surface-audit.cjs` | Runtime API audit script |
| `projects/my-monorepo/phase3b_business_control_surface_audit_report.json` | Runtime API evidence report |

## Seed Matrix Verified

| Scenario | User | Tenant(s) | Branches | Purpose |
|---|---|---|---|---|
| Single tenant single branch owner | `yuni.owner` | restaurant | 1 | Baseline restaurant owner |
| Single tenant multi branch owner | `budi.owner` | retail | 3 | Topbar/branch filtering baseline |
| Multi tenant owner | `dual.owner` | restaurant + laundry | 1 + 2 | Tenant switch baseline |
| Branch-limited cashier | `dewi.kasir` | restaurant | 1 assigned branch | RBAC branch isolation |
| Single branch basic plan owner | `basic.owner` | retail basic | 1 | Single-branch plan baseline |
| Dedicated laundry owner | `budi.owner.laundry` | laundry | 2 | Single-tenant laundry owner isolation |

## Runtime API Audit Result

```txt
PHASE3B_BUSINESS_CONTROL_SURFACE_PASS
checks=23
passed=23
failed=0
```

Report:

```txt
projects/my-monorepo/phase3b_business_control_surface_audit_report.json
```

## Sample Checks Covered

| ID | Check | Result | Notes |
|---|---|---|---|
| OWN-yuni.owner | Owner portfolio single restaurant tenant | PASS | `/users/me/tenants` returns restaurant tenant |
| OWN-budi.owner | Owner portfolio retail tenant | PASS | `/users/me/tenants` returns retail tenant |
| OWN-dual.owner | Multi-tenant owner portfolio | PASS | `/users/me/tenants` returns restaurant + laundry |
| OWN-basic.owner | Basic single-branch owner portfolio | PASS | `/users/me/tenants` returns basic retail tenant |
| OWN-budi.owner.laundry | Dedicated laundry owner portfolio | PASS | `/users/me/tenants` returns laundry tenant |
| RBAC-cashier-no-owner-portfolio | Cashier cannot see owner tenant portfolio | PASS | returns 0 rows |
| BR-yuni-single-restaurant | Single restaurant branch scope | PASS | `/branches` returns 1 branch |
| BR-budi-retail-multi-branch | Retail multi-branch scope | PASS | `/branches` returns 3 branches |
| BR-dual-home-restaurant | Dual owner home tenant branch scope | PASS | restaurant branch scoped correctly |
| BR-dual-switch-laundry | Dual owner switched tenant branch scope | PASS | `x-tenant-id` laundry returns 2 branches |
| BR-basic-single-retail | Basic owner branch scope | PASS | returns 1 branch |
| BR-budi-laundry-multi-branch | Laundry owner branch scope | PASS | returns 2 laundry branches |
| BR-cashier-branch-limited | Cashier branch scope | PASS | returns assigned branch only |
| RBAC-cashier-reject-cross-branch-write | Cashier blocked from cross-branch table open | PASS | 403 `BRANCH_OUT_OF_SCOPE` behavior |
| MOD-restaurant-tables-branch-context | Restaurant tables follow selected branch | PASS | `/tables?branchId=...` rows all match branch |

## Important Contract Clarification

`/users/me/tenants` is tenant portfolio only. It does not currently return branch lists. Branch detail is validated through `/branches` under the active tenant context.

This matters because:

```txt
- Tenant selector/topbar should use owner tenant portfolio.
- Branch selector/card should use branch-scoped endpoint after tenant context is selected.
- Treating `/users/me/tenants` as branch source would be a frontend contract bug.
```

## Mitigation Strategy

### Safe Now

```txt
1. Keep 3B sample-based, not full SmartPOS audit.
2. Use runtime API report as regression baseline for tenant/branch/RBAC control surface.
3. Expand only when a changed area touches tenant/branch/RBAC context.
4. Require approval before changing topbar, selector card, tenant switch, branch switch, auth store, axios tenant header, or scope middleware.
```

### If Future UI Change Touches Header Dropdown / Selector Card

Run these before merge:

```txt
1. `/users/me/tenants` owner portfolio check.
2. `/branches` per selected tenant check.
3. Cashier no-owner-portfolio check.
4. Cashier cross-branch write rejection check.
5. Module data follows branch check for touched module.
6. Frontend cache/state stale check for tenant/branch switching.
```

### What Remains Deferred

| Area | Status | Why Deferred |
|---|---|---|
| Visual topbar/dropdown smoke | deferred | Needs frontend/admin runtime visual pass |
| Selector card visual smoke | deferred | Needs frontend/admin runtime visual pass |
| Cache/state stale browser check | deferred | Needs browser/session runtime |
| Notification/plan/add-on control surface | not_in_3B | Separate domain; should become 3C or Phase 4 policy input |
| Dashboard multi-tenant matrix | future | Not active current behavior |

## Gate Verdict

```txt
PHASE_3B_BUSINESS_CONTROL_SURFACE_AUDIT=BASELINE_PASS_SAMPLE_BASED_NOT_FULLY_VERIFIED
confidence=medium_high_sample_only
```

Reason:

```txt
Seed matrix exists, owner/cashier logins pass, owner tenant portfolio passes, branch scope passes for single/multi/multi-tenant cases, cashier cannot access owner portfolio, cashier cross-branch write is rejected, and restaurant table/layout data follows branch context. HOWEVER this is RISK-BASED SAMPLE ONLY (6 scenarios), not exhaustive across all tenant types, roles, modules, edge cases, or laundry-only dedicated owner. Visual/cache browser smoke remains deferred and must not be silently considered passed.
```

## Sample Coverage Limitation

```txt
- Tested: restaurant owner, retail multi-branch owner, multi-tenant owner (restaurant+laundry), dedicated laundry-only owner, cashier, basic owner
- NOT fully tested: superadmin notification access, owner notification write, all plan tiers, all add-on combinations, frontend visual flows, cache stale state during rapid tenant switch
- Conclusion: 3B proves the PATTERN of tenant/branch/RBAC isolation is correct via representative samples (6 scenarios, 23 checks), NOT that every combination is safe.
```

## Next Recommendation

```txt
1. Do not jump to full Phase 4 autonomous policy yet.
2. Add 3C only if PM wants notification/plan/add-on as separate control surface.
3. If PM approves, use Phase 3B result as input to draft Phase 4 Risk Policy Matrix.
4. Keep auto-fix/action blocked.
```
