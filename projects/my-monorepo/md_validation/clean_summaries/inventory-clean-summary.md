# Inventory / Stock Operations Clean Summary Candidate

## Status

```txt
processed_reference_candidate
canonical_allowed: false
requires_pm_review: true
```

## Domain

```txt
inventory_operations
```

## Source Validation

| Source | Status |
|---|---|
| `T016_BATCH_1000_METADATA_TRIAL.md` | 44 inventory + 44 stock files (8.8% of corpus) |
| `BATCH_C_D_AUTHORITY_CLUSTER_REPORT.md` | Tier 1 (PM decisions), Tier 3 (specs/seed), Tier 5 (audit), high-risk for P-009 |
| `STOCK_DIVERGENCE_REPORT_PLAN.md` | Stock divergence analysis ready, final cutover blocked |
| `C-013-analysis.md` | Divergence analysis PASS_WITH_FOLLOW_UPS (mission C-013 closed) |
| `PHASE_4_RISK_POLICY_MATRIX_DRAFT.md` | P-009 (stock cutover high — blocked until divergence report + PM) |

## Current Clean Understanding

```txt
StockBalance.quantity = operational source of truth.
StockMovement = audit/explanation log.
Product.stock = legacy/display compatibility (Decimal 18,4).
Dual-write = intentional temporary strategy.

ItemType taxonomy (LD-1): stockable, service, material, menu, addon, package.
  - stockable: barang fisik sellable, deduct stock langsung
  - service: jasa, no stock tracking
  - material: bahan baku, NOT sellable, deduct via consumption/opname
  - menu: resto menu, optional recipe
  - addon: attached ke order (laundry/resto)

Warehouse model: 1 branch minimal 1 default warehouse.
  - LD-11: IN_TRANSIT virtual warehouse (branchId nullable)
  - StockTransfer: antar branch same-tenant
  - StockOpname: formal workflow DRAFT → APPROVED → POSTED

Product.stock integer precision loss documented in C-013 Pattern D.
```

## Core Rules

```txt
1. StockBalance is the operational source of truth for inventory.
2. Product.stock is legacy — do not use for new features.
3. StockMovement records all qty changes as audit trail.
4. Stock cutover is BLOCKED (P-009) until divergence report + PM approval.
5. Dual-write remains active; no removal without cutover gate.
6. ItemType drives behavior: stockable=track, service=no stock, material=no sell.
7. Warehouse granularity: 1 default per branch, multi-warehouse optional.
8. Decimal(18,4) is standard precision (C-011 confirmed).
```

## Current Conflict / Decision State

| Item | Status | Meaning |
|---|---|---|
| C-013 Stock divergence | CLOSED PASS | Analysis complete, 8 follow-ups deferred. Cutover blocked. |
| ADR-P002 Stock migration timing | PENDING | PM must approve staged migration/cutover timing. |
| Product.stock precision | RESOLVED | Decimal(18,4) confirmed per C-011. |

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
- Stock cutover / final migration (P-009)
- Dual-write removal
- Product.stock schema/semantics change
- Frontend stock display cutover
- Automatic stock correction (P-003)
```
