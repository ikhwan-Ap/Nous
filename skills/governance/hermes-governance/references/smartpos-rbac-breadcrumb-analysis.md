# SmartPOS RBAC-Breadcrumb Analysis Reference

## Session: 2026-06-08

### Key Finding
Breadcrumbs in SmartPOS do NOT enforce RBAC rules. They are static and reflect route structure only, not permission grants.

### Files Analyzed

#### Permission Matrix
- **Path**: `D:/App/laragon/www/JS-Project/hermes/projects/my-monorepo/business_flow_briefs/rbac-permission.md`
- **Key Roles**: superadmin, owner, admin, cashier, kitchen, staff, viewer
- **Cashier Restrictions**: Cannot access settings, tenants, user, role, moduleAccess, accounting, purchaseOrder, paymentGateway, paymentMethod, reports, supplier, banner, activityLog, shift

#### Breadcrumb Code
- **Base UI**: `D:/App/laragon/www/JS-Project/my-monorepo/apps/admin/src/components/ui/breadcrumb.tsx` — Pure UI components, no RBAC logic
- **Module Labels**: `D:/App/laragon/www/JS-Project/my-monorepo/apps/admin/src/lib/operational-breadcrumbs.ts` — Static label functions (restaurantModule(), posModule(), etc.), no role checking
- **Rendering Logic**: `D:/App/laragon/www/JS-Project/my-monorepo/apps/admin/src/components/layout/PageBreadcrumb.tsx` — Renders breadcrumbs based on items array, no permission filtering

#### Auth Session
- **Path**: `D:/App/laragon/www/JS-Project/my-monorepo/apps/admin/src/lib/auth-session.ts`
- **Contains**: `buildUiUserFromToken()` which extracts `roles` and `permissions` from JWT
- **Not Used**: Breadcrumb components don't consume this data

#### Module Map
- **Path**: `D:/App/laragon/www/JS-Project/my-monorepo/apps/admin/src/lib/operational-modules-map.ts`
- **Purpose**: Module isolation (restaurant ≠ laundry ≠ pos), NOT RBAC enforcement

### Gap Identified
The permission matrix declares strict role-based access control, but the breadcrumb UI is completely static. This means:
1. Breadcrumbs may show routes that are blocked for certain roles
2. No runtime filtering of breadcrumb segments based on user permissions
3. Potential information leakage (cashier sees "Settings" in breadcrumbs even though they can't access it)

### Recommendation
Implement dynamic breadcrumb generation that:
1. Reads user permissions from `auth-session.ts`
2. Filters breadcrumb segments based on role × resource matrix
3. Hides or disables segments for unauthorized routes

### Cross-Reference Files
- `D:/App/laragon/www/JS-Project/hermes/projects/my-monorepo/DOMAIN_REGISTRY_VALIDATION_STOCK_RBAC_PAYMENT.md`
- `D:/App/laragon/www/JS-Project/hermes/projects/my-monorepo/registry_split/domains/rbac-security.yaml`
