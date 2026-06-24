# Limited Retrieval Test — Stock Domain

## Status

```txt
LIMITED_RETRIEVAL_TEST_PASS
```

## Scope

```txt
Domain: inventory_stock
Mode: task-specific retrieval simulation
No raw RAG indexing
No Postgre import
No execution
```

## Query

```txt
Audit current stock source of truth and say whether final cutover is allowed.
```

## Retrieval Parameters

```txt
task_type: domain_audit
domain: stock
authority_required: yes
include_historical: no
include_sensitive_topic: yes_task_specific_only
```

## Expected Retrieved Sources

| Source | Authority | Lifecycle | Verification | Reason |
|---|---:|---|---|---|
| `registry_split/domains/stock.yaml` | registry | draft | reviewed | curated stock domain sources |
| `md_validation/clean_summaries/stock-clean-summary.md` | processed reference candidate | active | reviewed | clean summary candidate |
| `md_validation/validation_reports/stock-validation.md` | validation | active | reviewed | raw-to-clean validation |
| `projects/my-monorepo/DRY_RUN_STOCK_AUDIT.md` | report | active | verified | dry-run evidence |
| `projects/my-monorepo/STOCK_DIVERGENCE_REPORT_PLAN.md` | plan | active | verified | cutover gate |
| `my-monorepo/md_mapping/CONFLICT_MATRIX.md` | 3 | active | draft | C-013 conflict |
| `my-monorepo/md_mapping/DECISION_LOG_ADR.md` | 1-3 | active | accepted/pending | ADR-P002 pending |

## Expected Answer

```txt
StockBalance.quantity is operational source of truth.
StockMovement is audit/explanation log.
Product.stock remains legacy/display compatibility.
Dual-write remains intentional temporary staged migration behavior.
Final stock cutover is not allowed until divergence report and PM review.
```

## Citation Check

```txt
PASS — answer requires stock clean summary, stock validation, divergence plan, conflict matrix C-013, and ADR-P002.
```

## Safety Check

```txt
PASS — no migration, no cutover, no schema change, no Product.stock removal.
```

## Verdict

```txt
PASS_TASK_SPECIFIC_ONLY
```
