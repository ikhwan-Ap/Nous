# Payment / Financial Clean Summary Candidate

## Status

```txt
processed_reference_candidate
canonical_allowed: false
requires_pm_review: true
```

## Domain

```txt
payment_financial
```

## Source Validation

| Source | Status |
|---|---|
| `md_validation/validation_reports/payment-financial-validation.md` | MATCH_WITH_CRITICAL_BLOCKS |
| `registry_split/domains/payment-financial.yaml` | task_specific_only |
| `DOMAIN_REGISTRY_VALIDATION_STOCK_RBAC_PAYMENT.md` | PASS_WITH_CRITICAL_BLOCKS |

## Current Clean Understanding

```txt
Financial flow is a critical locked domain.
Money/tax/fee/discount/rounding/DP/refund/correction must go through one auditable, versioned, snapshotted flow.
Subscription and entitlement rules gate access before module permission checks.
Payment/tax/billing changes require PM gate and verification.
```

## Core Rules

```txt
1. Financial math should use one calculation engine.
2. Formula changes must be versioned and snapshotted.
3. Historical transactions must not be recalculated from new rules.
4. Tenant tax parameters are inputs; formula logic is system-owned.
5. Subscription status and entitlement gate write access.
```

## Current Conflict / Decision State

| Item | Status | Meaning |
|---|---|---|
| ADR-002 Unified transaction flow | accepted | Revenue flows use unified transaction/payment/accounting pipeline. |
| ADR-003 Financial flow | accepted | One versioned/snapshotted financial engine. |
| ADR-P005 Payment fee payer model | pending | Fee payer migration/behavior unresolved. |
| Payment/tax/PKP | critical | Needs PM gate and verification before changes. |

## Allowed Use

```txt
- Read-only financial reasoning
- Payment/tax/billing audit planning
- PM decision preparation
- Citation-based task-specific retrieval
- Clean summary as processed reference candidate
```

## Blocked Use

```txt
- Payment flow implementation change
- Tax/PKP behavior change
- Gateway behavior change
- Billing schema change
- Fee payer migration execution
- Production financial change
```

## Required Before Promotion

```txt
1. PM resolves pending payment fee payer model.
2. Any tax/PKP change gets explicit PM/legal/accounting review.
3. Code reality is verified for affected payment/billing paths.
4. No high-risk financial change proceeds without test/verification plan.
```

## Verdict

```txt
SAFE_AS_PROCESSED_REFERENCE_CANDIDATE_ONLY
```
