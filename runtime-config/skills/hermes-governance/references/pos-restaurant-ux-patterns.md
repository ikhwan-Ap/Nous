# POS/Restaurant UX Patterns — SmartPOS

> Last updated: 2026-06-12. Based on audit of `TableLayoutView.tsx`, `CashierPOS.tsx`, `RestaurantCashierView.tsx`.

## Current Architecture

### POS Flow
```
Owner → CashierDashboard (wizard) → CashierPOS (product grid + cart + checkout)
                                    ↕
                                    PaymentModal (stays modal for speed)
                                    ↕
                                    ReceiptDialog
```

### Restaurant Flow
```
Owner → CashierDashboard (wizard) → TableLayoutView (floor plan)
                                    ↕
                                    TableCard click → Side Panel (actions/order/payment)
                                    ↕
                                    RestaurantCashierView (menu grid + cart)
```

## Responsive Breakpoints (Post-Fix)

### Cart Panel (CashierPOS + RestaurantCashierView)
| Breakpoint | Width | Mode |
|-----------|-------|------|
| <768px (mobile) | `w-full` | Bottom sheet overlay (`fixed bottom-0 z-50`) |
| ≥768px (md) | `w-[320px]` | Side panel |
| ≥1024px (lg) | `w-[360px]` | Side panel |
| ≥1280px (xl) | `w-[420px]` | Side panel (full) |

### Product Grid (CashierPOS + RestaurantCashierView)
| Breakpoint | Columns |
|-----------|---------|
| <640px | 2 |
| ≥640px | 3 |
| ≥768px | 3 |
| ≥1024px | 4 |

### Table Grid (TableLayoutView)
| Breakpoint | Columns |
|-----------|---------|
| <640px | 2 |
| ≥640px | 3 |
| ≥768px | 4 |
| ≥1024px | 5 |
| ≥1280px | 6 |

**No max-w-4xl mx-auto** — grid is full width.

## Compact Mode Toggle

Both POS and Restaurant have `isCompact` state (default: false).

| Property | Normal | Compact |
|----------|--------|---------|
| Tile padding | `p-3.5` | `p-2` |
| Grid gap | `gap-4` | `gap-2` |
| Image height | `aspect-square` | `h-16` |
| Text size | `text-sm/text-base` | `text-xs` |

Toggle button: `Grid3X3` icon + "Padat"/"Normal" label.

## Table Card Info (Post-Fix)

Each table card now shows:
1. **Code** (e.g., "A1") — `text-lg font-bold`
2. **Capacity** (e.g., "👥 4") — badge with icon
3. **Order count + total** (occupied only) — "🛒 3 item · Rp 125.000"
4. **Elapsed time** (occupied only) — "⏱ 12m"
5. **Guest count** (occupied only) — "👥 2 tamu"
6. **Progress bar** (occupied only) — OrderProgressBar component

### Status Colors (Background per status)
| Status | Background | Border | Badge |
|--------|-----------|--------|-------|
| available | `bg-emerald-50` | `border-l-emerald-500` | `bg-emerald-100 text-emerald-700` |
| occupied | `bg-blue-50` | `border-l-blue-500` | `bg-blue-100 text-blue-700` |
| cleaning | `bg-gray-50` | `border-l-gray-400` | `bg-gray-100 text-gray-600` |
| reserved | `bg-amber-50` | `border-l-amber-500` | `bg-amber-100 text-amber-700` |

## Owner-as-Kasir Mode

### CashierDashboard Wizard
When owner navigates to POS with no active cashier session, shows:
- Title: "Buka Sesi Kasir Terlebih Dahulu"
- Description: "Sebagai owner, Anda bisa langsung membuka sesi kasir..."
- 3 quick action cards:
  1. "Buka Sesi Kasir" (LogIn icon, primary)
  2. "Pilih Meja" (MapPin icon, navigates to /pos/restaurant)
  3. "Kembali ke Dashboard" (ArrowLeft icon, navigates to /)

### CashierPOS Back Button
Topbar has "← Dashboard" button for owner to return to owner mode.

### Sidebar Auto-Collapse
**PLANNED but NOT implemented.** Note added to `useSidebarConfig.ts`. Do not claim this exists.

## Modal vs Form Decision (POS-specific)

| Component | Type | Reason |
|-----------|------|--------|
| PaymentModal | Modal | Kasir speed — must be fast |
| ReceiptDialog | Modal | Display-only + email field |
| NewOrderForm (laundry) | Modal → Future form | Complex, but cashier flow needs speed |
| PendingOrdersView reject | Modal | 1 field (reason) |
| CashierSessionsTable open | Modal | 1 field (opening cash) |
| CashierSessionsTable close | Modal | Reconciliation flow |

## Key Commit History

| Commit | Description |
|--------|-------------|
| `456b319` | Table grid full-width, responsive, card info enhanced |
| `99c1b25` | Cart panel responsive + product grid breakpoints |
| `674d62f` | Compact mode toggle |
| `92c1a6e` | Owner-as-kasir wizard + back button |
