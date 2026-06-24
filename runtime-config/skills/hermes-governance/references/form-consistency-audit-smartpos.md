# SmartPOS Form Consistency Audit — Reference Data

> Last updated: 2026-06-11. Based on actual codebase scan of `D:\App\laragon\www\JS-Project\my-monorepo`.

## Component Architecture

### OperationalPageShell (universal page wrapper)
- **Path:** `apps/admin/src/components/layout/OperationalPageShell.tsx`
- **Props:** title, children, backLink, backTo, hideBackButton, breadcrumb, banner, description, actions, footnote, className, wide
- **Max-width:** NONE — renders `w-full space-y-4`
- **`wide` prop:** Dead code — defined but never used in render logic, never passed by any consumer
- **Consumers:** 81 files total

### Consumer Classification (81 files)
- **47 LIST_PAGES** (tables/data grids) — need full width
- **15 FORM_PAGES** (create/edit) — use `FormPageLayout` wrapper (w-full, no max-width)
- **8 SPECIAL** (POS/KDS full-screen) — need full width
- **5 MIXED** (list + inline form)
- **6 infrastructure**

### 15 Form Pages (wrapped with FormPageLayout — w-full, no max-width)
1. `add-ons/new/page.tsx`
2. `add-ons/[id]/edit/page.tsx`
3. `inventory/products/new/NewProductContent.tsx`
4. `inventory/products/[id]/edit/EditProductContent.tsx`
5. `plans/new/page.tsx`
6. `plans/[id]/edit/page.tsx`
7. `platform-banners/new/page.tsx`
8. `platform-banners/[id]/edit/page.tsx`
9. `platform/users/[id]/edit/page.tsx`
10. `purchase-orders/new/page.tsx`
11. `stock-transfers/new/page.tsx`
12. `suppliers/new/page.tsx`
13. `suppliers/[id]/edit/page.tsx`
14. (implicit from inventory scan)
15. (implicit from tenant forms)

## Modal Components (3 competing patterns)

| Component | Path | Consumers | Max-Width |
|-----------|------|-----------|-----------|
| FormSheet | `components/shared/FormSheet.tsx` | 1 (CustomersList) | `max-w-lg` hardcoded |
| Modal | `components/ui/modal.tsx` | several | Size variants: sm/lg/xl |
| DialogContent | shadcn/ui | 2 (PaymentGateways, CreateTicket) | Per-dialog |

**Recommendation:** Deprecate FormSheet → migrate all to `Modal` (ui/modal.tsx) which has Escape key, scroll lock, size variants.

### Inline modals (bypass shared components)
- `laundry/packages/PackageForm.tsx` — `fixed inset-0 z-50` (max-w-lg)
- `laundry/orders/NewOrderForm.tsx` — `fixed inset-0 z-50` (max-w-lg)
- `cashier-sessions/CashierSessionsTable.tsx` — `fixed inset-0 z-50` (max-w-md)
- `cashier-dashboard/ActiveSessionCard.tsx` — `fixed inset-0 z-50` (max-w-md)

## Form Layout Width (UPDATED 2026-06-12)

**User correction:** Forms should use `w-full`, NOT centered max-width.

### FormPageLayout Component
- **Path:** `apps/admin/src/components/shared/FormPageLayout.tsx`
- **Current implementation:** `w-full space-y-6` (FIXED — was `max-w-3xl mx-auto`)
- **Purpose:** Wrapper only — adds consistent spacing, no width constraint
- **Consumer count:** 15 form pages

### Why NOT max-width for forms
- SmartPOS forms (TenantForm, PlanForm, AddOnForm) have 6-10+ fields, sections, data grids
- `max-w-3xl` (768px) constrains complex forms and makes them cramped
- `OperationalPageShell` already provides page structure — no need to further constrain
- Modal forms (FormSheet/Modal) keep their own max-width (512-672px) — this is fine for modals

## Max-Width Patterns in Codebase

| Pattern | Where Used |
|---------|-----------|
| `max-w-lg` (512px) | FormSheet default, Modal md, DialogContent |
| `max-w-md` (448px) | Inline cashier modals, blocker screens |
| `max-w-2xl mx-auto` (672px) | WebhooksManager, VouchersManager |
| `max-w-xl` (576px) | RequireTenantContext |
| `max-w-[420/480/520px]` | AuthShell (non-standard Tailwind) |
| `w-full` (no constraint) | OperationalPageShell |

## Breadcrumb System

### Components
- `components/ui/breadcrumb.tsx` — shadcn primitives (7 exports)
- `components/layout/PageBreadcrumb.tsx` — Main breadcrumb: Dashboard > Module > Page
- `lib/operational-breadcrumbs.ts` — Trail builders per module (restaurantModule, posModule, inventoryModule, etc.)

### Missing Features
- No tenant/branch name in breadcrumb (scope not visible)
- Platform vs Operational pages not distinguished visually
- Some pages don't use breadcrumb helpers at all

## Form Field Standards (from shadcn/ui)

```tsx
<FormItem className="space-y-2">     // ← standard 8px gap
  <FormLabel className="text-sm font-medium">  // ← standard label
  <FormControl />
  <FormDescription className="text-sm text-muted-foreground" />
  <FormMessage className="text-sm font-medium text-destructive" />  // ← standard error
</FormItem>
```

**Known violations:** Manual `space-y-1`/`space-y-3` overrides, uppercase labels, mixed error placement.
