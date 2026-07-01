# SmartPOS Frontend UI/UX Architecture

## Project Location

```
C:\Users\Ikhwan Jr\AppData\Local\Temp\opencode\my-monorepo-zip-backup\
```

This is a zip backup in a temp directory. The real project may be elsewhere — always search first.

## Stack

- **Framework**: Next.js 16 (React 19)
- **Styling**: Tailwind CSS 3.4 + `tailwindcss-animate`
- **Components**: Radix UI primitives (dialog, dropdown, select, tabs, alert-dialog, avatar, label, separator, slot)
- **Design System**: shadcn/ui pattern — `class-variance-authority` (CVA) + `tailwind-merge` + `clsx`
- **State**: Zustand (global) + React Query (server)
- **Forms**: React Hook Form + Zod validation
- **Icons**: Lucide React
- **Charts**: Recharts
- **Package Manager**: npm (NOT composer — composer is PHP)

## Monorepo Structure

```
my-monorepo/
├── apps/
│   ├── admin/          ← Frontend (Next.js)
│   │   ├── src/
│   │   │   ├── app/(dashboard)/   ← Page routes
│   │   │   ├── components/        ← Shared UI components
│   │   │   ├── modules/           ← Feature modules (pos, inventory, etc.)
│   │   │   ├── config/            ← Menu registry, sidebar config
│   │   │   ├── constants/         ← Permissions, etc.
│   │   │   ├── hooks/             ← Custom hooks
│   │   │   ├── lib/               ← Utilities
│   │   │   ├── store/             ← Zustand stores
│   │   │   ├── styles/            ← Global CSS
│   │   │   └── types/             ← TypeScript types
│   ├── backend/        ← API (Node.js + Prisma)
│   └── notification/   ← Notification service
├── final_agent/        ← Agent tasks & evidence
└── docs/               ← Documentation
```

## Key UI Components

### Layout Shell
- **`components/layout/DashboardLayout.tsx`** — Main shell: Sidebar + Topbar + Main content + Footer
- **`components/layout/Sidebar.tsx`** — Config-driven, permission-gated, collapsible (w-60 ↔ w-16)
- **`components/layout/Topbar.tsx`** — Top navigation bar
- **`components/layout/OperationalPageShell.tsx`** — Page wrapper with breadcrumb, title, description

### POS Module (`modules/pos/`)
- **`CashierPOS.tsx`** — Main cashier interface (724 lines). 2-column layout:
  - Left: Product browser (search + category tabs + product grid)
  - Right: Cart (items + subtotal + discount + tax + pay button)
- **`PaymentModal.tsx`** — Split payment dialog (cash, QRIS, e-wallet, card)
- **`ReceiptDialog.tsx`** — Receipt display after transaction

### Menu Registry (`config/menu-registry.ts`)
- Source of truth for all menu items
- Modules: `pos`, `restaurant`, `laundry`, `operational`, `finance`, `system`, `global`
- Each item: `{ id, label, icon, route, module, requiredPermission }`
- Sidebar resolves via `useSidebarConfig()` hook (fetches from backend per tenant×role)

### Page Pattern
```tsx
// Standard POS page pattern:
<WithPermission permission={PERMISSIONS.XXX}>
  <OperationalPageShell wide breadcrumb={...} title="..." description="...">
    <ModuleSessionGate module="pos">
      <ActualContent />
    </ModuleSessionGate>
  </OperationalPageShell>
</WithPermission>
```

### Design Tokens
- `bg-primary`, `bg-primary-hover` — Primary brand color
- `bg-brand`, `bg-brand-hover`, `bg-brand-soft` — Brand accent
- `bg-background` — Page background
- `bg-card` — Card/surface background
- `text-foreground` — Main text
- `text-muted-foreground` — Secondary text
- `text-success`, `text-warning`, `text-danger` — Semantic colors
- `border-border` — Default border
- `rounded-xl`, `rounded-2xl` — Border radius (large touch targets)
- `shadow-card`, `shadow-focus` — Shadow system

### Button Variants (CVA)
- `default` — Primary action (bg-primary, white text)
- `destructive` — Danger action (bg-danger)
- `outline` — Secondary action (border + hover brand)
- `ghost` — Subtle action (transparent + hover bg)
- `accent` — Accent action (bg-accent)
- `brand` — Brand action (bg-brand)

### Sizes
- `default` — h-10 px-4
- `sm` — h-8 px-3 text-xs
- `lg` — h-11 px-6
- `icon` — h-10 w-10

## POS Cashier UX Flow

1. **Session Gate**: Must open cashier session first (branch + shift + opening cash)
2. **Product Selection**: Search → Category filter → Tap product → Auto-add to cart
3. **Cart Management**: +/- quantity, item discount, remove item, clear cart
4. **Payment**: Open PaymentModal → Select method(s) → Split payment → Confirm
5. **Receipt**: ReceiptDialog → Print or email → "Transaksi Baru"

## Offline Support
- `useOnlineStatus()` — Detects online/offline
- `useOfflineQueue()` — Queues transactions when offline
- `useSyncOfflineQueue()` — Syncs when back online
- Visual: OfflineBanner, QueueWarningBanner, WifiOff indicator in sidebar

## Session Management
- `useCurrentSession(branchId)` — Gets active cashier session
- `useModuleSession("pos", branchId)` — Module-specific session
- Badge: "Sesi Aktif" (green) or "Tidak Ada Sesi" (gray)
- Dialog: Buka Sesi → Pilih Branch → Auto-detect Shift → Kas Awal → Catatan

## Branch Context
- `useBranchContext()` — Selected branch state
- `useTenantContext()` — Tenant context (superadmin sees branch selector)
- `BranchSelectorBar` — Branch picker component

## Known UI/UX Gaps (as of 2026-06-08)
1. No keyboard shortcuts (F1-F12) for POS operations
2. No barcode scanner input handler
3. No "Quick Pay" button for instant cash payment
4. Receipt uses English ("Thank you for your purchase!")
5. Grid product is static (3 cols, no list/grid toggle)
6. Footer "SmartPOS Admin" shows in cashier mode (should be hidden)
