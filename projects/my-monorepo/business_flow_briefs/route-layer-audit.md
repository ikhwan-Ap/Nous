# ROUTE LAYER AUDIT — SmartPOS 3-Layer Migration Evidence Pack

> **Purpose:** Evidence untuk Planner governance agar bisa menyusun phase plan matang.
>
> **Status:** DRAFT — Phase 0 audit | **Date:** 2026-06-15
>
> **Scope:** Cross-cutting (Backend route files + Frontend layout components)

---

## 1. Current Architecture

### 1.1 Route Registry Structure

```
apps/backend/src/routes/
  index.js              → Mount /api + /api/csrf-token + /api/v1
  v1/
    index.js            → Registry: public, platform, tenant, hybrid, catchall
    public.routes.js    → Auth, onboarding, validation, webhook, public order
    platform.routes.js  → Superadmin control-plane (26 modules)
    tenant.routes.js    → Tenant operational (53 modules)
    hybrid.routes.js    → Shared tenant+platform (16 modules)
    catchall.routes.js  → Root-mounted legacy/integration
```

### 1.2 Route File Inventory

| Module | Routes File | Endpoints | Kind |
|--------|-----------|-----------|------|
| accounting | accounting.routes.js | 23 | tenant |
| activityLog | activityLog.routes.js | 3 | platform |
| addOn | addOn.routes.js | 5 | hybrid |
| addons | addons.routes.js | 3 | — |
| apiDocs | apiDocs.routes.js | 1 | shared |
| apiKeys | apiKey.routes.js | 5 | platform |
| auth | auth.routes.js | 14 | public |
| auth | totp.routes.js | — | public |
| banner | banner.routes.js | 7 | tenant |
| billing | billing.routes.js | 10 | hybrid |
| billing | checkout.routes.js | — | hybrid |
| billing | invoiceManagement.routes.js | — | hybrid |
| branch | branch.routes.js | 7 | tenant |
| branchSettings | branchSettings.routes.js | 3 | tenant |
| bulkProducts | bulkProducts.routes.js | 1 | tenant |
| bundle | bundle.routes.js | 3 | tenant |
| cashierSession | cashierSession.routes.js | 8 | tenant |
| customer | customer.routes.js | 5 | tenant |
| customerImport | customerImport.routes.js | 3 | tenant |
| dashboard | dashboard.routes.js | 8 | tenant |
| dataProtection | dataProtection.routes.js | 3 | platform |
| downgrade | downgrade.routes.js | 3 | tenant |
| emailTemplates | emailTemplate.routes.js | 5 | platform |
| entitlement | entitlement.routes.js | 2 | platform |
| export | export.routes.js | 2 | tenant |
| impersonation | impersonation.routes.js | 5 | platform |
| inventory | inventory.routes.js | 17 | tenant |
| inventoryAlerts | inventoryAlerts.routes.js | 4 | tenant |
| inventoryMode | inventoryMode.routes.js | 1 | tenant |
| invitation | invitation.routes.js | 6 | tenant |
| kds | kds.routes.js | 4 | tenant |
| laundryAddon | laundryAddon.routes.js | 5 | tenant |
| loyalty | loyalty.routes.js | 5 | tenant |
| maintenance | maintenance.routes.js | 4 | platform |
| moduleAccess | moduleAccess.routes.js | 2 | platform |
| monitoring | tenantHealth.routes.js | 3 | platform |
| notifications | notificationLog.routes.js | 12 | platform |
| notifications | notificationTemplate.routes.js | — | platform |
| notifications | whatsapp.routes.js | — | platform |
| onboarding | onboarding.routes.js | 3 | tenant |
| paymentGateway | paymentGateway.routes.js | 5 | platform |
| payment-gateway | webhookTest.routes.js | 5 | hybrid |
| paymentMethod | paymentMethod.routes.js | 5 | tenant |
| payments | manualPayment.routes.js | 4 | tenant |
| permission | permission.routes.js | 1 | platform |
| pettyCash | pettyCash.routes.js | 3 | tenant |
| plan | plan.routes.js | 5 | platform |
| platformBanner | platformBanner.routes.js | 11 | platform |
| platformCoupon | platformCoupon.routes.js | 3 | platform |
| platformDashboard | platformDashboard.routes.js | 2 | platform |
| poReceiving | poReceiving.routes.js | 2 | tenant |
| pos | pos.routes.js | — | tenant |
| productImport | productImport.routes.js | — | tenant |
| publicLaundry | publicLaundry.routes.js | — | public |
| publicOrder | pendingOrder.routes.js | — | public |
| publicOrder | publicOrder.routes.js | — | public |
| purchaseOrder | purchaseOrder.routes.js | — | tenant |
| rateLimiting | rateLimitDashboard.routes.js | — | tenant |
| receipts | receipts.routes.js | — | tenant |
| recipe | recipe.routes.js | — | tenant |
| reportExport | reportExport.routes.js | — | tenant |
| reports | reports.routes.js | — | tenant |
| reports/performance | performance.routes.js | — | tenant |
| role | role.routes.js | — | platform |
| scopeAssignment | scopeAssignment.routes.js | — | platform |
| security | loginAnomaly.routes.js | — | platform |
| serviceOrder | serviceOrder.routes.js | — | tenant |
| settings | platformSettings.routes.js | — | platform |
| settings | settings.routes.js | — | tenant |
| shift | shift.routes.js | — | tenant |
| shiftAssignment | shiftAssignment.routes.js | — | tenant |
| shiftSwapBulk | shiftSwapBulk.routes.js | — | tenant |
| shiftSwapRequest | shiftSwapRequest.routes.js | — | tenant |
| sidebarConfig | sidebarConfig.routes.js | — | platform |
| stockMovement | stockMovement.routes.js | — | tenant |
| stockOpname | stockOpname.routes.js | — | tenant |
| stockTransfer | stockTransfer.routes.js | — | tenant |
| subscription | subscription.routes.js | — | platform |
| subscription | trial.routes.js | — | platform |
| supplier | supplier.routes.js | — | tenant |
| supportTicket | supportTicket.routes.js | — | tenant |
| table | table.routes.js | — | tenant |
| tableSession | tableSession.routes.js | — | tenant |
| telegram | telegram.routes.js | — | shared |
| tenant | tenant.routes.js | — | platform |
| tenantDomain | tenantDomain.routes.js | — | platform |
| tenantLimits | tenantLimits.routes.js | — | platform |
| tenantPaymentGateway | tenantPaymentGateway.routes.js | — | hybrid |
| user | user.routes.js | — | platform |
| validator | validator.routes.js | — | shared |
| voucher | voucher.routes.js | — | tenant |
| webhook | webhook.routes.js | — | shared |
| webhooks | webhook.routes.js | — | shared |

> **Total: ~98 route files across ~85 modules**

### 1.3 Middleware Chain

```
authenticateAccessToken  →  tenantGuard  →  requireTenantContext  →  permissionGuard  →  withReadScope/withWriteScope
```

**Key guard behaviors:**

| Middleware | Platform Page | Tenant Page | Shared Page |
|-----------|--------------|-------------|-------------|
| authenticateAccessToken | ✅ Required | ✅ Required | ✅ Required |
| tenantGuard | Not required (superadmin) | ✅ Required | Not required |
| requireTenantContext | Optional | ✅ Required | ❌ Skip |
| withReadScope | Superadmin scope | Tenant scope | ❌ None |
| permissionGuard | PLATFORM_* perms | USER_*/MODULE_* perms | None/Public |

### 1.4 tenant.middleware.js (Existing)

```js
// Superadmin: tenantId=null ALLOWED, uses X-Tenant-Id/X-Branch-Id headers
// All other users: tenantId MUST be present, otherwise 403
// Sets: req.isSuperadmin, req.tenantId, req.branchId, req.scope
```

---

## 2. Scanner Findings (Batch Scan — 69 Features, 143 Pages)

### 2.1 Summary

| Severity | Count | Features Affected |
|----------|-------|-------------------|
| CRITICAL | 0 | — |
| HIGH | 109 | 16 features |
| MEDIUM | 472 | 69 features |

### 2.2 HIGH Findings (16 Features)

**All HIGH findings = pages with NO permission guard.** Expected for public/auth/marketing pages:

| Feature | H | M | Guard |
|---------|---|---|-------|
| Dashboard | 27 | 9 | NO GUARD |
| Activity Log | 9 | 7 | NO GUARD |
| Impersonation Logs | 9 | 7 | NO GUARD |
| Login History | 9 | 7 | NO GUARD |
| Notification Logs | 9 | 7 | NO GUARD |
| Onboarding | 9 | 8 | NO GUARD |
| My Businesses | 6 | 7 | NO GUARD |
| Register | 6 | 7 | NO GUARD |
| Profile | 4 | 4 | NO GUARD |
| Forgot Password | 3 | 3 | NO GUARD |
| Login | 3 | 3 | NO GUARD |
| Loyalty | 3 | 3 | NO GUARD |
| Reset Password | 3 | 3 | NO GUARD |
| Track Marketing | 3 | 3 | NO GUARD |
| Vouchers | 3 | 3 | NO GUARD |
| Webhooks | 3 | 3 | NO GUARD |

> **Assessment:** Dashboard HIGH = 27 karena fetch banyak endpoint tanpa guard. Ini menjadi concern utama — shared layout fetch di root page.

### 2.3 MEDIUM Findings — RULE-5

**RULE-5:** Tenant/owner page calls platform backend route.

**Root cause:** Shared layout components (DashboardLayout, Sidebar, Topbar) are **always mounted** on all pages and fetch platform endpoints through child components and stores:

| Component | Fetches | Guard | Status |
|-----------|---------|-------|--------|
| `Topbar > SuperadminSupportEntry` | `/v1/tenants` | `enabled: isSuperadmin` | ✅ OK |
| `Topbar > useActiveImpersonation` | `/v1/impersonation/active` | `enabled: isSuperadmin` | ✅ OK |
| `SubscriptionBanner` | `/v1/subscriptions/my-status` | `enabled: !!user && !isSuperadmin` | ✅ OK |
| `GracePeriodBanner` | `/v1/subscriptions/grace-period` | `enabled: !!user && !isSuperadmin` | ✅ OK |
| `DashboardLayout > ModuleAccentProvider` | `/v1/tenants/me` | `enabled: !!user` | ⚠️ Always on tenant pages |
| **`Sidebar`** | Menu registry + permissions | Via store | ⚠️ Always mounted |
| **`DashboardLayout` > PageContextGate** | Page context registry | Via registry | ⚠️ Always mounted |
| **`BranchContextSelector`** | `/v1/branches` | `tenantContext` | ⚠️ Mounted on all tenant pages |
| **`BusinessLocationDropdown`** | `/v1/branches` | `tenantContext` | ⚠️ Mounted on all tenant pages |

### 2.4 Top MEDIUM (RULE-5) Features by Count

| Feature | M | EPS | Description |
|---------|---|-----|-------------|
| Restaurant | 11 | 34 | Heavy table data |
| Tables | 11 | 34 | Same restaurant module |
| Platform Users | 11 | 15 | Superadmin user mgmt |
| Users | 11 | 15 | Tenant user mgmt |
| Order Marketing | 11 | 27 | Public order |
| KDS | 10 | 18 | Kitchen display |
| Module Access | 10 | 22 | Platform config |
| POS Cashier | 10 | 27 | POS checkout |
| POS Kiloan | 10 | 27 | POS weight-based |
| POS Refunds | 10 | 21 | POS refunds |

---

## 3. Problem Statement

### 3.1 Root Cause

Shared layout components (DashboardLayout, Sidebar, Topbar) mount on **every page** in the `(dashboard)` layout group. These components — directly or through child components — fetch data from endpoints classified as `platform` (RULE-5 violations).

### 3.2 Why Route Duplication is WRONG

```
❌ Bikin route baru untuk bypass scanner:
   - Hides boundary leak, doesn't fix it
   - Permission drift between duplicate routes
   - Support mode bypass risk
   - RBAC migration becomes inconsistent
   - Notification PII cross-tenant risk
   - Route sprawl: hard to delete, test, enforce
```

### 3.3 Target Architecture: 3-Layer Separation

```
shared/          → Endpoint safe for all contexts (capability, config, public)
platform-only/   → Only superadmin / support mode audited
tenant-only/     → Must be tenant-scoped, tenantId cannot be null
```

**Existing registry already has buckets:** public, platform, tenant, hybrid, catchall.
**Hybrid bucket** becomes the main reclassification target — each endpoint must be classified as `shared`, `platform-only`, or `tenant-only`.

---

## 4. Formal Layer Definitions (Draft)

### 4.1 `shared`
- Can be called from ANY page context (public, tenant, superadmin)
- Does NOT leak tenant data or platform data
- Does NOT require tenantId
- Does NOT require superadmin role
- Examples: `/v1/tenants/me` (current user's own data), `/v1/capabilities`, menu metadata, public config

### 4.2 `platform-only`
- Only called from superadmin pages
- Requires superadmin role (or support-mode with X-Tenant-Id)
- Must NOT be called from tenant/owner pages unless support mode active
- Examples: `/v1/users/owners`, `/v1/branches/by-tenant`, `/v1/impersonation`, `/v1/tenant-domains/*`

### 4.3 `tenant-only`
- Only called from tenant operational pages
- Requires tenantGuard (tenantId must not be null for non-superadmin)
- Branch scope enforced via withReadScope/withWriteScope
- Examples: `/v1/inventory`, `/v1/pos/*`, `/v1/branches` (tenant-scoped), `/v1/users` (tenant-scoped)

---

## 5. High-Level Phase Structure (for Planner to Detail)

### Phase 1: Audit & Classify Every Endpoint
- Classify every endpoint in every route file as: `shared` | `platform-only` | `tenant-only`
- Create master `ROUTE_CLASSIFICATION.csv`
- Identify hybrid endpoints that need splitting

### Phase 2: Route File Separation
- Split files where module has mixed layers (e.g., `user.routes.js` has both platform + tenant endpoints)
- Convention: `module.routes.js` → tenant-only, `module.platform.routes.js` → platform-only, `module.shared.routes.js` → shared
- Update v1 registry buckets

### Phase 3: Middleware Enforcement
- `shared` → authenticateAccessToken only
- `platform-only` → authenticateAccessToken + superadminGuard
- `tenant-only` → authenticateAccessToken + tenantGuard + requireTenantContext
- Layer enforcement factory: `layerGuard(layer)`

### Phase 4: Frontend Context-Aware Layout Gating
- DashboardLayout, Sidebar, Topbar → only mount/fetch when page context matches
- Query `enabled` guards based on `pageContext` (tenant | platform | shared | public)
- SubscriptionBanner → already gated (✅)
- Topbar useActiveImpersonation → already gated (✅)
- Sidebar menu → needs context-aware rendering

### Phase 5: Scanner RULE-5 → 0
- After all phases: RULE-5 should be zero
- Any remaining MEDIUM = expected (shared routes)

### Phase 6: RBAC & Migration Impact Review
- Regression test: role, permission, support mode, impersonation, multi-tenant picker
- Audit: notification, activity log, login history access

---

## 6. Evidence Sources

| Source | Path | Type |
|--------|------|------|
| Route files | `apps/backend/src/modules/**/*.routes.js` | File inventory |
| v1 Registry | `apps/backend/src/routes/v1/index.js` | Code |
| Middleware | `apps/backend/src/middlewares/teenant.middleware.js` | Code |
| Scanner results | `scripts/batch-page-scanner.py` output | JSON |
| Layout components | `apps/admin/src/components/layout/*.tsx` | Code |
| SubscriptionBanner | `apps/admin/src/components/shared/SubscriptionBanner.tsx` | Code |
| Impersonation hooks | `apps/admin/src/modules/impersonation/impersonation.hooks.ts` | Code |

---

## 7. Open Questions for PM

1. **Notification Log** — route kind=platform, but currently mounted in DashboardLayout. Should notification be reclassified as `shared` (redacted summary only) or kept `platform-only` and removed from layout?
2. **Activity Log** — same question. Superadmin-only or shared-redacted?
3. **Login History** — superadmin-only or owner-visible?
4. **Branch fetching** — `/v1/branches` vs `/v1/branches/by-tenant`. Should `/v1/branches` (tenant-scoped) stay in tenant bucket while `/v1/branches/by-tenant` stays in platform-only? Or merge into one `shared` endpoint with context-aware response?
5. **Hybrid bucket** — some endpoints (paymentGateway, tenantPaymentGateway, addOn) are in hybrid. Should they be split into separate tenant + platform files or classified as `shared` with permission gating?
