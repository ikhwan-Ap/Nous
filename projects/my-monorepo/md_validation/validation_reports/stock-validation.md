# Stock Raw-to-Clean Validation

## Status

```txt
REVIEWED_DOMAIN_VALIDATION
```

## Pair

```txt
id: stock-001
domain: inventory_stock
risk_level: high
```

## Raw Evidence

| Source | Role |
|---|---|
| `registry_split/domains/stock.yaml` | curated domain registry |
| `projects/my-monorepo/DRY_RUN_STOCK_AUDIT.md` | verified dry-run evidence |
| `projects/my-monorepo/STOCK_DIVERGENCE_REPORT_PLAN.md` | read-only divergence plan |
| `my-monorepo/md_mapping/CONFLICT_MATRIX.md` | conflict and drift tracker |
| `my-monorepo/md_mapping/DECISION_LOG_ADR.md` | accepted/pending decisions |
| `projects/my-monorepo/DOMAIN_REGISTRY_VALIDATION_STOCK_RBAC_PAYMENT.md` | domain registry validation |

## Clean Candidate

| Source | Role |
|---|---|
| `HERMES_PM_QA_CLEAN_FULL_SUMMARY.md` | clean summary candidate |

## Validation

| Check | Verdict | Notes |
|---|---|---|
| Coverage | MATCH | Clean summary captures StockBalance source of truth, StockMovement audit log, Product.stock legacy/display compatibility, and dual-write temporary state. |
| Faithfulness | MATCH | Does not instruct migration execution or cutover. |
| Conflict | MATCH | Aligns with C-013: Product.stock deprecated but dual-write still active, intentional/open. |
| Staleness | NEEDS_PM_REVIEW | Must be rechecked after divergence report or PM cutover decision. |
| Authority | MATCH | ADR-P002 keeps stock migration timing pending. |
| Risk | NEEDS_PM_REVIEW | Stock remains high-risk; cutover remains blocked. |

## Current Safe Interpretation

```txt
StockBalance.quantity = operational source of truth.
StockMovement = audit/explanation log.
Product.stock = legacy/display compatibility.
Dual-write = temporary/staged migration behavior.
Final stock cutover = not approved.
```

## Hard Blocks

```txt
- no stock cutover
- no dual-write removal
- no Product.stock schema or semantics change without PM
- no frontend stock display cutover without divergence report
- no automatic stock correction
```

## Verdict

```txt
MATCH_WITH_PM_REVIEW_REQUIRED
```

## Required Next Step

```txt
Create clean stock summary only as processed_reference candidate.
Run read-only divergence report before any cutover discussion.
```
