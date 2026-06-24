# Clean Promotion Queue

## Status

```txt
PROMOTION_QUEUE_DRAFT
```

## Queue

| ID | Clean Candidate | Domain | Current Status | Required Before Promotion | Target Status |
|---|---|---|---|---|---|
| CLEAN-001 | `HERMES_PM_QA_CLEAN_FULL_SUMMARY.md` | hermes_governance | clean_candidate | Validate against md_mapping, batch 200, dashboard, task ledger | processed_reference |
| CLEAN-002 | `projects/my-monorepo/HERMES_MAPPING_FRAMEWORK_ANALYSIS.md` | framework_governance | clean_candidate | Create adopt/adapt/reject bridge and PM review if replacing rules | processed_reference |
| CLEAN-003 | `md_validation/clean_summaries/stock-clean-summary.md` | inventory_stock | processed_reference_candidate | PM review + divergence report before canonical | canonical_candidate_after_pm_review |
| CLEAN-004 | `md_validation/clean_summaries/rbac-security-clean-summary.md` | rbac_security | processed_reference_candidate | PM review before canonical/security changes | canonical_candidate_after_pm_review |
| CLEAN-005 | `md_validation/clean_summaries/payment-financial-clean-summary.md` | payment_financial | processed_reference_candidate | PM review + fee/tax/payment decisions before canonical | canonical_candidate_after_pm_review |

## Promotion Rules

```txt
- Clean candidate cannot override source of truth.
- Any high-risk domain requires PM review.
- Any conflict goes to CONFLICT_MATRIX or PM_DECISION_QUEUE.
- Processed reference can guide reasoning, not canonical execution.
```
