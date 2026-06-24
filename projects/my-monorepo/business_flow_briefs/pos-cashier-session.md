# POS / Cashier Session Brief

## Status

```txt
processed_reference_candidate
```

## Verdict Rules

```txt
Read-only POS/cashier explanation: allowed_read_only
Cashier session audit/plan: allowed_planning_only
Changing cashier session/payment/stock behavior: needs_pm_review
```

## Current Understanding

```txt
Cashier/POS is operational workspace.
Cashier role should have minimal menu and branch/JWT-locked operational access.
Active transaction/session pages should lock context until completed/cancelled.
POS stock display/cutover is high-risk because Product.stock may still be legacy/display fallback.
```

## Citations

```txt
final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md
final_agent/project/state/PERMISSION_MATRIX.md
md_validation/clean_summaries/stock-clean-summary.md
md_validation/clean_summaries/payment-financial-clean-summary.md
```

## Hard Blocks

```txt
- no cashier permission expansion without PM
- no payment behavior change
- no POS stock cutover without divergence report
- no active session context switching without rule
```
