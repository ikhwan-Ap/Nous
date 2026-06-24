# Stock / Inventory Brief

## Status

```txt
processed_reference_candidate
```

## Verdict Rules

```txt
Read-only stock audit: allowed_read_only
Divergence report plan: allowed_planning_only
Stock cutover: needs_pm_review / blocked until divergence report
```

## Current Understanding

```txt
StockBalance.quantity = operational source of truth.
StockMovement = audit/explanation log.
Product.stock = legacy/display compatibility.
Dual-write = temporary staged migration behavior.
Final stock cutover is not approved.
```

## Citations

```txt
md_validation/clean_summaries/stock-clean-summary.md
md_validation/validation_reports/stock-validation.md
projects/my-monorepo/STOCK_DIVERGENCE_REPORT_PLAN.md
projects/my-monorepo/DRY_RUN_STOCK_AUDIT.md
hermes-mapping/mapping/CONFLICT_MATRIX.md
hermes-mapping/mapping/DECISION_LOG_ADR.md
```

## Hard Blocks

```txt
- no stock cutover
- no dual-write removal
- no Product.stock schema/semantics change
- no automatic stock correction
```
