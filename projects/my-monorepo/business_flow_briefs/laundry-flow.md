# Laundry Flow Brief

## Status

```txt
processed_reference_candidate
```

## Verdict Rules

```txt
Read-only laundry flow explanation: allowed_read_only
Laundry flow doc/audit plan: allowed_planning_only
Changing payment/status/accounting behavior: needs_pm_review
```

## Current Understanding

```txt
Laundry flow has known doc/code drift.
Conflict matrix C-010 says old docs claim Terima→Proses→Selesai→Bayar, while code pays before complete with 7 statuses.
Do not change code automatically; stale docs need review/update.
```

## Citations

```txt
hermes-mapping/mapping/CONFLICT_MATRIX.md
hermes-mapping/mapping/BUG_STATUS_UPDATE.md
final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md
md_validation/clean_summaries/payment-financial-clean-summary.md
```

## Hard Blocks

```txt
- no laundry flow code change without PM
- no payment/status semantics change without verification
- no stale doc treated as current truth
- no accounting behavior change
```
