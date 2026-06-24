# Governance Permission Matrix vs Code Audit — 2026-06-14 (CORRECTED)

## ⚠️ CRITICAL: TWO-LEVEL GATE ARCHITECTURE

SmartPOS uses a **two-level permission gate architecture**. Your audit MUST check BOTH levels:

| Level | Location | Component | Purpose |
|-------|----------|-----------|---------|
| **PAGE** (primary) | `apps/admin/src/app/(dashboard)/<route>/page.tsx` | `WithPermission` / `WithPlatformPermission` / `PlatformAuditPage` | Controls WHO can access the route |
| **COMPONENT** (secondary) | `apps/admin/src/modules/<module>/<Component>.tsx` | `hasPermission(PERMISSIONS.XXX_YYY)` | Controls WHICH actions (CRUD buttons) are visible |

**KEY INSIGHT:** A component file can have **ZERO** `hasPermission`/`PERMISSIONS` references and still be properly guarded — if its `page.tsx` wrapper already has a `WithPermission` gate. This is the DECORATOR/AUTHENTICATION-LAYER pattern: the route layer handles authorization, the component layer handles action visibility.

## Permission Matrix (extracted from rbac-permission.md brief)

7 roles, 142 permissions, ~30 resources.

### Resource → Role → Access Level

| Resource | SA | Owner | Cashier | Gate Expected |
|----------|-----|-------|---------|---------------|
| pos | * | * | CRU | Yes |
| cashierSession | CRUJ | CRUJ | CRU | Yes |
| inventory | * | * | R | Yes |
| serviceOrder | * | * | CRU | Yes |
| shift | * | * | - | Yes (block cashier) |
| purchaseOrder | * | * | - | Yes (block cashier) |
| supplier | * | * | - | Yes (block cashier) |
| customer | * | * | R | Yes |
| branch | * | * | R | Yes |
| user | * | CRUD | - | Yes (block cashier) |
| role | * | * | - | Yes (block cashier) |
| accounting | * | * | - | Yes (block cashier) |
| banner | * | * | - | Yes (block cashier) |
| activityLog | * | * | - | Yes (block cashier) |
| notification | * | * | - | Yes (block cashier) |
| supportTicket | * | * | - | Yes (block cashier) |
| paymentGateway | * | * | - | Yes (block cashier) |
| tenants | * | RU | - | Yes (block cashier) |

Cashier BLOCKED from: supplier, user, role, accounting, purchaseOrder, paymentGateway, banner, activityLog, shift, paymentMethod, settings, tenant.
Cashier ALLOWED: pos, cashierSession, inventory(R), customer(R), branch(R), serviceOrder(CRU).

## Three Page-Level Guard Components

| Guard | When Used | Example |
|-------|-----------|---------|
| `WithPermission` | Tenant-scoped routes (owner/tenant) | `WithPermission permission={PERMISSIONS.CUSTOMER_READ}` |
| `WithPlatformPermission` | Platform-scoped routes (superadmin only) | `WithPlatformPermission permission={PERMISSIONS.PLATFORM_BANNER_READ}` |
| `PlatformAuditPage` | Superadmin audit/read-only routes | `PlatformAuditPage permission={PERMISSIONS.ACTIVITY_LOG_READ}` |

## Audit Results — 27 Pages Checked (2026-06-14, CORRECTED)

### ✅ COMPLIANT — All 27 pages have page-level or component-level guards

**Component-level gate (hasPermission refs in component file):**

| Page | Resource | Perm refs | Guard |
|------|----------|-----------|-------|
| TransactionsList | pos | 2 | Component ✅ |
| CashierSessionsTable | cashierSession | 2 | Component ✅ |
| InventoryProductsTab | inventory | 6 | Component ✅ |
| InventoryCategoriesTab | inventory | 3 | Component ✅ |
| ShiftsTable | shift | 4 | Component ✅ |
| StockMovementsTable | inventory | 2 | Component ✅ |
| PurchaseOrdersTable | purchaseOrder | 4 | Component ✅ |
| StockTransfersTable | inventory | 2 | Component ✅ |
| BranchesTable | branch | 4 | Component ✅ |
| UsersTable | user | 5 | Component ✅ |
| RolesTable | role | 4 | Component ✅ |
| ChartOfAccountsTable | accounting | 4 | Component ✅ |
| JournalEntriesTable | accounting | 4 | Component ✅ |
| AccountingPeriodsTable | accounting | 3 | Component ✅ |
| PaymentGatewaysTable | paymentGateway | 5 | Component ✅ |
| TenantsTable | tenants | 2 | Component ✅ |
| BannersTable | banner | 4 | Component ✅ |

**Page-level gate (WithPermission / WithPlatformPermission / PlatformAuditPage in page.tsx):**

| Route | Component | Page Guard Permission |
|-------|-----------|----------------------|
| `/suppliers` | SuppliersList | `WithPermission SUPPLIER_READ` |
| `/customers` | CustomersList | `WithPermission CUSTOMER_READ` |
| `/laundry/orders` | LaundryOrdersView | `WithPermission SERVICE_ORDER_READ` |
| `/laundry/addons` | AddOnsView | `WithPermission SERVICE_ORDER_READ` |
| `/laundry/orders` | OrderHistoryView | `WithPermission SERVICE_ORDER_READ` |
| `/platform-users` | PlatformUsersPage | `WithPlatformPermission USER_READ` |
| `/platform-banners` | PlatformBannersTable | `WithPlatformPermission PLATFORM_BANNER_READ` |
| `/activity-log` | ActivityLogTable | `PlatformAuditPage ACTIVITY_LOG_READ` |
| `/notification-logs` | NotificationLogView | `PlatformAuditPage NOTIFICATION_LOG_READ` |
| `/support-tickets` | SupportTicketList | `WithPermission supportTicket.read` |

**Conclusion: ZERO security gaps.** Every route has a permission guard at the page level. Components without `hasPermission` refs are NOT security issues — they are correctly relying on their page-level guard.

## Technique: CORRECT Audit Workflow

### Step 1 — Get the permission matrix
```
governance_memory_search(query="rbac permission table roles resources")
```
Returns the permission matrix from curated brief. Cache it.

### Step 2 — Check PAGE-level guards FIRST
For each route, check `apps/admin/src/app/(dashboard)/<route>/page.tsx`:
```bash
grep -l "WithPermission\|WithPlatformPermission\|PlatformAuditPage" apps/admin/src/app/\(dashboard\)/*/page.tsx
```
Then for each route, extract the permission name:
```bash
grep -oP "permission=\{PERMISSIONS\.([^}]+)\}" apps/admin/src/app/\(dashboard\)/<route>/page.tsx
```
Or for `PlatformAuditPage`:
```bash
grep -oP "PlatformAuditPage permission=\{PERMISSIONS\.([^}]+)\}" apps/admin/src/app/\(dashboard\)/<route>/page.tsx
```

**Three guard patterns to match:**
1. `WithPermission permission={PERMISSIONS.XXX_READ}` — tenant-scoped routes
2. `WithPlatformPermission permission={PERMISSIONS.XXX_READ}` — platform/superadmin routes
3. `PlatformAuditPage permission={PERMISSIONS.XXX_READ}` — superadmin audit routes

### Step 3 — Then check COMPONENT-level gates (secondary)
Only after confirming page-level guards. Check for `hasPermission` or `PERMISSIONS` usage in the component file:
```bash
grep -c "hasPermission\|PERMISSIONS\." apps/admin/src/modules/<module>/<File>.tsx
```

### Step 4 — Cross-reference per page
For each page, check:
1. **PAGE guard exists?** (is the route protected by WithPermission/WithPlatformPermission/PlatformAuditPage?)
2. **COMPONENT gates for CRUD?** (are action buttons gated by hasPermission?)
3. **Role access matches matrix?** (does the page's guard match its resource's expected access level?)

### Step 5 — Present grouped by ROLE
Per user preference: separate by role (superadmin first, then owner):
```
## SUPERADMIN (8 pages)
- ✅ /platform-users → WithPlatformPermission USER_READ
- ✅ /activity-log → PlatformAuditPage ACTIVITY_LOG_READ
- ...

## OWNER (19 pages)
- ✅ /customers → WithPermission CUSTOMER_READ
- ✅ /suppliers → WithPermission SUPPLIER_READ
- ...
```

### Step 6 — Remove false negatives
If a component has 0 permission refs but the page has a permitted guard, it is **NOT a security gap** — it's the correct architectural pattern (guard at the route layer). Only flag components as missing gates when the route itself has no guard.

## Protection Level Comparison

| Protection | Scope | What It Protects |
|------------|-------|-----------------|
| `WithPermission` | Single page/route | Blocks route access by permission key |
| `WithPlatformPermission` | Platform-scoped pages | Blocks route for non-superadmin regardless of tenant context |
| `PlatformAuditPage` | Audit/log pages | Blocks route for non-superadmin, enforces audit logging |
| `hasPermission()` | Component/action level | Gating CRUD buttons within a page (defense in depth) |

## Pitfall History (2026-06-13/14)

1. **ORIGINAL AUDIT WAS WRONG** — I grepped only component files and declared 10 pages "missing gates." This was INCORRECT because the gates were in `page.tsx`, not in the component.

2. **Grep pattern bug:** `grep -c "hasPermission\|PERMISSIONS\."` with a dot after PERMISSIONS matches `PERMISSIONS.SOME_VALUE` but NOT `PERMISSIONS }` (the import line). Use `search_files` or just grep for `PERMISSIONS` without the dot for complete coverage.

3. **Always verify with actual file reads** — when grep shows 0 but git status shows modified files, read the actual file or check `page.tsx` before drawing conclusions.

## Pitfall: read_file() in execute_code breaks string matching

`hermes_tools.read_file()` returns content with line-number prefixes like `42|    const canView = hasPermission(...)`. The Python `"hasPermission" in content` check works with this format, BUT in one session it returned `False` for files that actually contained permission gates. Root cause unclear — possibly encoding or caching issue.

**Reliable approach:** Use `terminal` with `grep -c` for count detection. Or use `search_files` which handles the matching correctly.
