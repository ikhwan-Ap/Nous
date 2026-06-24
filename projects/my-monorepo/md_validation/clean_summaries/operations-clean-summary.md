# Operations Clean Summary Candidate

## Status

```txt
processed_reference_candidate
canonical_allowed: false
requires_pm_review: true
```

## Domain

```txt
operations
```

## Source Validation

| Source | Status |
|---|---|
| `T016_BATCH_1000_METADATA_TRIAL.md` | 56 files in operations domain (5.6% of corpus) |
| `BATCH_C_D_AUTHORITY_CLUSTER_REPORT.md` | Tier 1 (PM decisions), Tier 2 (framework specs), Tier 5 (module flow audits) |
| `PHASE_3B_BUSINESS_CONTROL_SURFACE_AUDIT.md` | Restaurant table/layout branch context verified (sample) |
| `PHASE_4_RISK_POLICY_MATRIX_DRAFT.md` | P-004 (tenant/branch critical), P-006 (topbar/UI critical), P-009 (stock high) |

## Current Clean Understanding

```txt
Operations domain covers POS, restaurant, laundry, cashier workflow,
refund/void, module access, and operational flow documentation.

POS: Multi-POS support with posType (retail/restaurant/all).
Restaurant: table, tableSession, serviceOrder, KDS routing.
Laundry: LaundryAddon, LaundryConsumptionRule, ServiceOrder.
Cashier: CashierSession, Shift, ShiftAssignment, ShiftSwap.

ModuleAccess table gates modules per role+branch (pos, inventory, accounting).
ModuleAccess enforcement at route level is NOT yet verified (GAP-02 from C-014).
Sidebar visibility is UX-only; backend/data-scope enforcement remains authority.

Cashier cross-branch write: 403 BRANCH_OUT_OF_SCOPE (confirmed in 3B).
Cashier session: open/close with opening/closing cash, cash difference.
Shift: fixed/permanent assignment with swap request mechanism.
```

## Core Rules

```txt
1. POS operations follow posType routing (retail/restaurant/laundry).
2. Cashier scope is branch-limited — cannot write across branches (3B confirmed).
3. ModuleAccess gates which modules appear per role+branch.
4. Refund/void restricted to owner+superadmin (T-036 policy, C-015 confirmed).
5. CashierSession records revenue attribution + payment collection independently.
6. Shift swap requires approval (pending → approved/rejected).
7. Restaurant table sessions follow branch context (3B confirmed).
```

## Current Conflict / Decision State

| Item | Status | Meaning |
|---|---|---|
| ModuleAccess route enforcement | UNVERIFIED | GAP-02: need to verify accounting exclusion from cashier at route level. |
| Refund/void policy | CONFIRMED | Admin cannot refund/void (PM approved T0142 G2). Owner+superadmin only. |
| KDS isolation | UNTESTED | Kitchen role exists but no kitchen seed user (GAP-03). |
| Plan-tier module access | UNVERIFIED | Basic plan gets [pos, inventory] only. Route enforcement unverified (GAP-05). |

## Allowed Use

```txt
- Read-only reasoning
- Module flow audit
- Cashier workflow reference
- PM decision preparation
- Citation-based task-specific retrieval
```

## Blocked Use

```txt
- ModuleAccess semantics change without PM (P-005)
- Topbar/UI control change without visual smoke (P-006)
- POS type routing change without 3B/3C regression
- Autonomous operational fix (P-003)
```
