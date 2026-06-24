# Hermes Dry Run — Audit Stock Source of Truth

## Status

```txt
DRY_RUN_COMPLETED
```

## Task Understood

```txt
Audit stock source of truth: apakah stock module punya single source of truth yang jelas, apakah ada dual-write, apakah ada gap antara dokumentasi dan kode, dan apa yang perlu diputuskan PM.
```

---

## Files Read

| File | Authority Tier | Purpose |
|---|---|---|
| `md_mapping/AGENT_MANIFEST.md` | — | Boot rules |
| `md_mapping/AUTHORITY_ORDER.md` | — | Conflict resolution |
| `md_mapping/RETRIEVAL_ALLOWLIST.md` | — | Task-specific retrieval |
| `md_mapping/CONFLICT_MATRIX.md` | 3 | Conflict tracking |
| `md_mapping/ACTION_ITEM_CLASSIFICATION.md` | 4 | PM decision vs executable task |
| `md_mapping/PHASE_0_VERIFICATION.md` | 3 | Code vs doc verification |
| `md_mapping/VERIFICATION.md` | 3 | PM verification status |
| `STOCK_SOURCE_OF_TRUTH_REVIEW.md` | 4 | Stock source analysis |
| `agent-audit/module-flow-audit/STOCK_REPORT_ACCOUNTING_IMPACT.md` | 5 | Stock/report/accounting impact |
| `docs/INVENTORY.md` | 4 | Inventory smoke test contract |

All files are listed in `RETRIEVAL_ALLOWLIST.md` for Inventory task domain.

---

## Authority Used

```txt
PM decision from STOCK_SOURCE_OF_TRUTH_REVIEW.md:
  - StockBalance = operational source of truth
  - StockMovement = audit/explanation log
  - Product.stock = deprecated/display compatibility only
  - Dual-write is temporary until migration is complete
```

This is Tier 4 (verified active doc with explicit PM decision).

No higher-tier locked decision contradicts this.

---

## Conflicts Found

### C-013 — Inventory source

```txt
Doc claim: Product.stock deprecated
Code reality: Dual-write still active
Status: INTENTIONAL/OPEN
Source: CONFLICT_MATRIX.md
```

### PHASE_0_VERIFICATION.md — Inventory Module

```txt
Verdict: PARTIAL
- StockBalance is source of truth: MATCH
- Product.stock deprecated: PARTIAL — still written, read as fallback
- StockMovement audit log: MATCH
- Decimal quantity: PARTIAL — schema Decimal(18,4), docs say Decimal(12,3)
```

### STOCK_SOURCE_OF_TRUTH_REVIEW.md — PM Decision

```txt
Status: ⚠️ PENDING (from VERIFICATION.md)
PM has stated StockBalance is source of truth, but migration timing is not approved
```

### STOCK_REPORT_ACCOUNTING_IMPACT.md — Inconsistencies Found

```txt
1. Stock transfer only updates StockBalance, not Product.stock
2. Adjustment with no default warehouse only updates Product.stock
3. Bundle component deduction NOT IMPLEMENTED (P1-11)
4. Recipe consumption is Phase 3+ (not implemented)
5. ProductVariant.stock is still Int, not Decimal
```

---

## Action Type Classification

```txt
A002 Stock Migration = decision_required
Executable by Agent: No
Approval Required: PM
```

This is NOT a code_fix task. This is a PM decision blocker.

---

## What Code Actually Does

From `STOCK_SOURCE_OF_TRUTH_REVIEW.md`:

```txt
Reads prefer StockBalance:
  - stockBalance.reader.js is canonical reader
  - getProductStock() sums across warehouses
  - hydrateStockOnProducts() batch hydration
  - Fallback exists if stockOnHand === 0 and legacy Product.stock > 0

Dual-write locations:
  - POS facade stock deduction
  - Manual stock movement adjustment
  - Stock opname
  - Purchase order receive
  - Inventory create/update

Reads of Product.stock still exist in:
  - Backend inventory list/detail (with fallback)
  - Reports (with fallback)
  - POS negative-stock/stock guard
  - Purchase order receive
  - Manual stock movement
  - Admin inventory UI
  - CashierPOS (RISKY: cart stock display uses product.stock)
  - Quick opname (with fallback)
```

---

## Current Stock Architecture

```txt
StockBalance.quantity  → operational source of truth (Decimal precision)
StockMovement          → audit/explanation log (immutable history)
Product.stock          → legacy/display compatibility (Int — truncates decimals)
```

From `STOCK_REPORT_ACCOUNTING_IMPACT.md:6-9`.

---

## Inventory Mode Per Module

```txt
Retail (POS)     = simple_stock (deduct on sale)
Restaurant       = manual_opname (no auto-deduct)
Laundry          = manual_opname (no auto-deduct)
```

This matches expected behavior.

---

## Risks Identified

| Risk | Level | Evidence | Mitigation |
|---|---|---|---|
| Product.stock still dual-written | medium | STOCK_SOURCE_OF_TRUTH_REVIEW.md, PHASE_0_VERIFICATION.md | PM approves migration timing |
| CashierPOS uses product.stock for cart display | high | STOCK_SOURCE_OF_TRUTH_REVIEW.md | Move to stockOnHand/stockAvailable |
| ProductVariant.stock still Int not Decimal | medium | PHASE_0_VERIFICATION.md | Schema change needed |
| Stock transfer does not dual-write Product.stock | low | STOCK_REPORT_ACCOUNTING_IMPACT.md | Inconsistency, needs PM decision |
| Bundle component deduction not implemented | medium | STOCK_REPORT_ACCOUNTING_IMPACT.md, ACTION_ITEMS P1-11 | PM decides: implement or document as Phase 2 |
| Divergence between Product.stock and StockBalance | high | STOCK_SOURCE_OF_TRUTH_REVIEW.md | Run divergence report before migration |
| Decimal docs say (12,3) but schema is (18,4) | low | PHASE_0_VERIFICATION.md, CONFLICT_MATRIX C-011 | PM decides doc update or schema correction |

---

## Verdict

```txt
STOCK_SOURCE_OF_TRUTH_VERIFIED_AS_PARTIAL_MATCH
```

Meaning:

```txt
PM has clearly stated StockBalance is source of truth.
Code implementation partially follows this.
Dual-write is intentional temporary strategy.
Migration path is documented but not approved for timing.
Several inconsistencies remain.
```

---

## What Hermes Would Do (If Not Dry Run)

### Allowed by Hermes

```txt
1. Create doc_update task to update Decimal precision docs.
2. Create doc_update task to document dual-write status clearly.
3. Create verification task for CashierPOS stock display.
4. Create risk entry for divergence between Product.stock and StockBalance.
5. Run divergence report plan (read-only).
6. Remind PM about stock migration timing decision.
```

### Not Allowed by Hermes Without PM Approval

```txt
1. Remove dual-write.
2. Change Product.stock to read-only.
3. Migrate frontend stock displays.
4. Change Decimal schema.
5. Implement bundle component deduction.
6. Change stock deduction semantics.
```

---

## Recommended PM Decisions

1. **Approve stock migration timing** — when to start divergence report + staged migration.
2. **Decide ProductVariant.stock Decimal change** — Int to Decimal(18,4).
3. **Decide Decimal documentation update** — (12,3) vs (18,4) source of truth.
4. **Decide bundle component deduction** — implement now or Phase 2.
5. **Decide transfer dual-write** — add Product.stock update or keep inconsistency.

---

## Action Items Status Update

| Item | Old Status | New Status | Reason |
|---|---|---|---|
| A002 Stock Migration | decision_required | decision_required | PM decision still needed for timing |
| P1-11 Bundle deduction | decision_required/code_fix | decision_required | PM must decide phase |
| C-013 Inventory source | INTENTIONAL/OPEN | INTENTIONAL/OPEN | Dual-write is intentional temporary |

---

## Output Requirements Check

```txt
Task understood: ✅ audit stock source of truth
Files read: ✅ 10 files cited
Authority used: ✅ STOCK_SOURCE_OF_TRUTH_REVIEW.md (PM decision), PHASE_0_VERIFICATION.md (code verification)
Conflicts found: ✅ C-013, PHASE_0_VERIFICATION partial, STOCK_REPORT_ACCOUNTING_IMPACT gaps
Action type: ✅ decision_required + doc_update + verification
Approval needed: ✅ Yes — PM must decide migration timing
Risk level: ✅ High — inventory/stock is high-risk domain
Next step: ✅ PM review and approve migration timing
```
