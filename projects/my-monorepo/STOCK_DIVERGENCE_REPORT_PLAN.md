# Stock Divergence Report Plan — Read-Only

## Status

```txt
PLAN_ONLY_READ_ONLY
```

## Purpose

Menyiapkan langkah aman sebelum stock final cutover dari `Product.stock` legacy/dual-write ke `StockBalance` penuh.

## Current Understanding

```txt
StockBalance = operational source of truth
StockMovement = audit/explanation log
Product.stock = legacy/display compatibility until cutover
Dual-write = still intentional temporary strategy
```

## What This Plan Is Not

```txt
- bukan migration execution
- bukan remove dual-write
- bukan schema change
- bukan stock correction otomatis
- bukan production data mutation
```

## Report Goal

Bandingkan nilai stok legacy vs canonical candidate:

```txt
Product.stock
vs
SUM(StockBalance.quantity) by product/tenant/warehouse/branch scope
```

## Suggested Read-Only Columns

| Column | Source | Purpose |
|---|---|---|
| tenantId | Product | tenant scope |
| productId | Product | identity |
| sku | Product | human lookup |
| name | Product | human lookup |
| legacyProductStock | Product.stock | legacy/display stock |
| stockBalanceTotal | SUM(StockBalance.quantity) | operational stock |
| delta | stockBalanceTotal - legacyProductStock | divergence |
| warehouseCount | StockBalance | distribution context |
| lastMovementAt | StockMovement.createdAt | latest movement evidence |
| lastMovementReason | StockMovement.reason/type | explanation clue |

## Read-Only SQL Sketch

```sql
SELECT
  p."tenantId",
  p.id AS "productId",
  p.sku,
  p.name,
  p.stock AS "legacyProductStock",
  COALESCE(SUM(sb.quantity), 0) AS "stockBalanceTotal",
  COALESCE(SUM(sb.quantity), 0) - p.stock AS delta,
  COUNT(DISTINCT sb."warehouseId") AS "warehouseCount",
  MAX(sm."createdAt") AS "lastMovementAt"
FROM "Product" p
LEFT JOIN "StockBalance" sb ON sb."productId" = p.id
LEFT JOIN "StockMovement" sm ON sm."productId" = p.id
WHERE p."deletedAt" IS NULL
GROUP BY p."tenantId", p.id, p.sku, p.name, p.stock
HAVING ABS(COALESCE(SUM(sb.quantity), 0) - p.stock) > 0.0001
ORDER BY ABS(COALESCE(SUM(sb.quantity), 0) - p.stock) DESC;
```

## Interpretation Rules

| Finding | Meaning | Action |
|---|---|---|
| delta = 0 | legacy and StockBalance aligned | safe candidate |
| delta != 0, movement exists | explain via movement history | review movement |
| delta != 0, no movement | likely backfill/import gap | investigate |
| Product.stock integer truncation | legacy precision loss | do not trust Product.stock |
| StockBalance missing | product not migrated/backfilled | prepare backfill plan |

## Cutover Gate

Final stock cutover boleh dipertimbangkan hanya jika:

```txt
1. Divergence report is reviewed.
2. High-delta products are explained or backfilled.
3. Frontend reads prefer stockOnHand/stockAvailable.
4. Backend readers no longer require Product.stock fallback.
5. PM approves removal or freeze of Product.stock write reliance.
```

## Hermes Verdict

```txt
STOCK_STAGED_MIGRATION_CONFIRMED
FINAL_CUTOVER_NOT_READY_UNTIL_DIVERGENCE_REPORT
```
