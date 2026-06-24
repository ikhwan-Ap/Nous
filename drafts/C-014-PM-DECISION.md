# C-014 PM Decision & Close

Date: 2026-06-06
Decider: PM
Status: Final

## PM Decision Summary

PM reviewed C-014 RBAC deep-dive audit post W-002 PASS_WITH_FOLLOW_UPS.

### Role System Redesign Required

```
PM decision:
- Role system too rigid (owner/admin/cashier/staff/kitchen/viewer hardcoded)
- Staff can be admin, admin can be waiter, waiter can be cashier — real Indonesian business flow
- Give DEFAULT roles only, let OWNER manage their own business permissions
- Don't enforce strict role boundaries at scope level — that's accounting software (Odoo) style, not POS
```

### New Role: Asisten Owner

```
PM decision:
- Asisten owner = new role for owner's personal assistant
- Tenant-wide scope (NOT branch-scoped), limited permissions
- Only relevant for: single-tenant multi-branch OR multi-tenant multi-branch
- NOT relevant for 1 tenant 1 branch (owner can handle alone)
```

### User Creation Bug

```
PM decision:
- User without branchId = BUG DESIGN, not data drift
- Fix: enforce branch assignment during user creation
```

### Plan Tier

```
PM decision:
- Plan already valid. Check seeder for basic plan enforcement (1 tenant, 1 branch, limited users)
```

### Smoke Test

```
PM decision:
- DEFERRED until all RBAC gaps fixed
- Smoke test matrix is huge (many users, many scenarios)
- Don't go deep on smoke test at this phase
```

### Forward to C-015

All decisions forwarded to new mission **C-015 RBAC Redesign Analysis**.
```

## Closure

```txt
MISSION C-014: CLOSED_WITH_PM_DECISION
W-001 ANALYSIS: COMPLETE (PASS_WITH_FOLLOW_UPS)
W-002 REVIEW: COMPLETE (PASS_WITH_FOLLOW_UPS)
PM DECISION: W-003 QA + W-005 RISK SKIPPED — PM decided directly
10 GAPS IDENTIFIED → FORWARDED TO C-015
9 FOLLOW-UPS → CONSOLIDATED INTO C-015 SCOPE
NEXT: C-015 RBAC Redesign Analysis
```
