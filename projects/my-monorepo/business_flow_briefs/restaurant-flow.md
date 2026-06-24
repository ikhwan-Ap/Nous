# Restaurant Flow Brief

## Status

```txt
processed_reference_candidate
```

## Verdict Rules

```txt
Read-only restaurant flow explanation: allowed_read_only
Restaurant flow plan/audit: allowed_planning_only
Changing order/payment/stock/accounting behavior: needs_pm_review
```

## Current Understanding

```txt
Restaurant is a vertical operational flow with table/KDS/order/payment interactions.
Branch context is required for operational pages.
KDS and restaurant modules must respect entitlement, business type, permission, and branch scope.
Recipe/component stock deduction is not automatically enabled unless explicitly implemented/approved.
```

## Citations

```txt
final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md
final_agent/project/state/PERMISSION_MATRIX.md
final_agent/project/state/billing/ENTITLEMENT_RULES.md
md_validation/clean_summaries/stock-clean-summary.md
md_validation/clean_summaries/payment-financial-clean-summary.md
```

## Hard Blocks

```txt
- no restaurant stock semantics change without PM
- no payment/accounting behavior change
- no KDS/permission scope bypass
- no cross-vertical tenant mixing by default
```
