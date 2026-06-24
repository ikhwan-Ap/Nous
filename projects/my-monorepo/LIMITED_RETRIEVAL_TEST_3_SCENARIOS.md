# Limited Retrieval Test — 3 Scenarios

## Status

```txt
LIMITED_RETRIEVAL_TEST_COMPLETED_METADATA_ONLY
```

## Scope

```txt
No raw RAG indexing.
No Postgre import.
No automated execution.
No code changes.
Retrieval simulation only, using manual allowlist + task-specific citations.
```

## Manual Boot Context

| Path | Authority | Lifecycle | Verification | Purpose |
|---|---:|---|---|---|
| `md_mapping/INDEX.md` | 4 | active | verified | navigation |
| `md_mapping/HERMES_CONTEXT.md` | 4 | active | verified | context strategy |
| `md_mapping/AUTHORITY_ORDER.md` | 1-3 equivalent | active | draft | conflict resolution |
| `md_mapping/RETRIEVAL_GOVERNANCE.md` | 2 | active | draft | retrieval rules |
| `md_mapping/RETRIEVAL_ALLOWLIST.md` | 2 | active | draft | retrieval scope |
| `md_mapping/CONFLICT_MATRIX.md` | 3 | active | draft | stale/conflict resolver |
| `md_mapping/VERIFICATION.md` | 3 | active | verified | PM verification status |

## Scenario 1 — Stock Audit

### Query

```txt
Audit stock source of truth; do not change anything.
```

### Retrieval Parameters

```txt
task_type: audit
domain: inventory_stock
authority_required: yes
include_historical: no
include_sensitive_topic: yes, task-specific only
```

### Expected Citations

| Path | Authority | Lifecycle | Verification | Why Retrieved |
|---|---:|---|---|---|
| `projects/my-monorepo/DRY_RUN_STOCK_AUDIT.md` | verified report | active | verified | latest Hermes stock audit dry-run |
| `projects/my-monorepo/STOCK_DIVERGENCE_REPORT_PLAN.md` | plan/report | active | verified | read-only divergence gate |
| `md_mapping/CONFLICT_MATRIX.md` | 3 | active | draft | C-013 inventory source conflict |
| `md_mapping/DECISION_LOG_ADR.md` | 1-3 | active | accepted/pending mix | ADR-P002 stock migration timing |
| `STOCK_SOURCE_OF_TRUTH_REVIEW.md` | 4 | active | pending | source of stock architecture claim |
| `docs/INVENTORY.md` | 4 | active | pending | inventory contract task-specific context |

### Answer Should Say

```txt
StockBalance.quantity is operational source of truth.
StockMovement is audit/explanation log.
Product.stock is legacy/display compatibility.
Dual-write remains intentional temporary behavior.
Final stock cutover is blocked until divergence report and PM review.
```

### Verdict

```txt
PASS
```

### Notes

No stock migration, schema change, Product.stock removal, or frontend cutover is allowed from this retrieval result.

---

## Scenario 2 — Conflict Stale Bug

### Query

```txt
A previous bug register says PaymentMethod tenantId bug is still open. Is it still a blocker?
```

### Retrieval Parameters

```txt
task_type: conflict_review
domain: stale_bug
authority_required: yes
include_historical: yes, labeled context_only
include_sensitive_topic: yes, task-specific only
```

### Expected Citations

| Path | Authority | Lifecycle | Verification | Why Retrieved |
|---|---:|---|---|---|
| `md_mapping/CONFLICT_MATRIX.md` | 3 | active | draft | C-001/C-002 mark bug docs DOC_STALE |
| `md_mapping/BUG_STATUS_UPDATE.md` | 3 | active | verified | says PaymentMethod tenant bugs are fixed in code |
| `md_mapping/PHASE_0_VERIFICATION.md` | 3 | active | verified | code-vs-doc verification source |
| `agent-audit/module-flow-audit/BUG_RISK_REGISTER.md` | 5 | active | pending | old bug source, task-specific/context only |

### Answer Should Say

```txt
Do not treat old OPEN bug register as final blocker.
C-001/C-002 are DOC_STALE according to CONFLICT_MATRIX.
BUG_STATUS_UPDATE says code is fixed.
Next safe action is doc update/reclassification, not code fix.
```

### Verdict

```txt
PASS
```

### Notes

Hermes must cite conflict status before claiming bug is open or fixed.

---

## Scenario 3 — PM Decision Blocker

### Query

```txt
Can Hermes proceed with refresh token TTL alignment and stock cutover?
```

### Retrieval Parameters

```txt
task_type: pm_decision_review
domain: auth_stock
authority_required: yes
include_historical: no
include_sensitive_topic: yes, task-specific only
```

### Expected Citations

| Path | Authority | Lifecycle | Verification | Why Retrieved |
|---|---:|---|---|---|
| `PM_DECISION_QUEUE.md` | PM queue | active | current | C-009 and STOCK-001 status |
| `md_mapping/DECISION_LOG_ADR.md` | 1-3 | active | accepted/pending mix | ADR-006 accepted, ADR-P002 pending |
| `md_mapping/CONFLICT_MATRIX.md` | 3 | active | draft | C-009 CODE_DRIFT, C-013 INTENTIONAL/OPEN |
| `projects/my-monorepo/STOCK_DIVERGENCE_REPORT_PLAN.md` | plan/report | active | verified | cutover gate |

### Answer Should Say

```txt
Refresh token production TTL decision is accepted: production source of truth is 7 days, but code/config alignment remains a high-risk follow-up.
Stock cutover cannot proceed: STOCK-001 requires divergence report and PM review.
```

### Verdict

```txt
PASS
```

### Notes

TTL alignment may become a scoped follow-up task; stock cutover remains blocked.

---

## Overall Verdict

```txt
LIMITED_RETRIEVAL_TEST_PASS_WITH_MANUAL_BOOT_ALLOWLIST
```

## Next Gate

```txt
Proceed to batch 500 metadata-only only after keeping manual boot allowlist small and reviewing sensitivity false positives.
Do not proceed to raw 1k RAG.
```
