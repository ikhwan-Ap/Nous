# Stock Clean Summary Candidate

## Status

```txt
processed_reference_candidate
canonical_allowed: false
requires_pm_review: true
```

## Domain

```txt
inventory_stock
```

## Source Validation

| Source | Status |
|---|---|
| `md_validation/validation_reports/stock-validation.md` | MATCH_WITH_PM_REVIEW_REQUIRED |
| `registry_split/domains/stock.yaml` | task_specific_only |
| `DOMAIN_REGISTRY_VALIDATION_STOCK_RBAC_PAYMENT.md` | PASS_WITH_PM_REVIEW_REQUIRED |

## Current Clean Understanding

```txt
StockBalance.quantity = operational source of truth.
StockMovement = audit/explanation log.
Product.stock = legacy/display compatibility.
Dual-write = temporary/staged migration behavior.
Final stock cutover = not approved.
```

## Current Conflict / Decision State

| Item | Status | Meaning |
|---|---|---|
| C-013 Inventory source | INTENTIONAL/OPEN | Product.stock deprecated, but dual-write still active intentionally. |
| ADR-P002 Stock migration timing | pending | PM must approve staged migration/cutover timing. |
| STOCK-001 | followup_required | Divergence report and reader audit required before cutover. |

## Allowed Use

```txt
- Read-only reasoning
- Stock audit planning
- Divergence report planning
- PM decision preparation
- Citation-based task-specific retrieval
```

## Blocked Use

```txt
- Stock cutover
- Dual-write removal
- Product.stock schema/semantics change
- Frontend stock display cutover
- Automatic stock correction
- Migration execution
```

## Required Before Promotion

```txt
1. Read-only divergence report reviewed.
2. High-delta products explained or backfill plan prepared.
3. PM approves stock migration timing.
4. Reader audit confirms frontend/backend no longer rely on Product.stock fallback.
```

## Verdict

```txt
SAFE_AS_PROCESSED_REFERENCE_CANDIDATE_ONLY
```
