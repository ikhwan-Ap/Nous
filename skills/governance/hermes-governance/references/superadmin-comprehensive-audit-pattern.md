# Superadmin Comprehensive Audit Pattern

## Overview
When the user asks to verify that superadmin features are working correctly — branch fetching, sidebar, breadcrumbs, UI/UX — use this multi-dimensional audit pattern.

## Final Verification Results (2026-06-12)

| Metric | Score | Status |
|--------|-------|--------|
| Branch fetching tenantContext | 33/33 | ✅ ALL CLEAN |
| Local useBranches wrappers | 0 | ✅ NONE REMAIN |
| Breadcrumbs | 13/13 | ✅ ALL PRESENT |
| Superadmin sidebar groups | 6 groups | ✅ CORRECT |
| UI/UX guards | All permission-gated | ✅ CORRECT |
| PlatformAuditPage scope | Clears stale headers | ✅ CORRECT |
| TypeScript errors | 0 | ✅ CLEAN |
| Feature data flow verified | **6/8** | ⚠️ 2 UNVERIFIED |
| Overall confidence | 88% | Partial |

### Incomplete Data Flow Verifications

**Monitoring (#6) — `TenantHealthView`**:
- ✅ Guard: `WithPlatformPermission("monitoring.read")`
- ❌ NOT verified: API endpoint, data parsing, component rendering, interaction
- Component path: `apps/admin/src/components/monitoring/TenantHealthView.tsx` (or similar)

**Platform Settings (#8) — `PlatformSettingsTab`**:
- ✅ Guard: `WithPlatformPermission` + Support Mode block
- ❌ NOT verified: Form fields, validation schema, mutation hooks, error handling
- Component path: `apps/admin/src/modules/settings/...`

**To complete verification:** Read each component file, trace hook → API → parsing → display → interaction (same 5-step pattern used for features #1-5, #7).

## Audit Dimensions

### 1. Superadmin Feature Architecture — Platform vs Tenant Entities

**This is the key distinction for superadmin:**

| Entity Type | Modules | API Endpoint | Scope Reason |
|-------------|---------|-------------|--------------|
| **Platform-level** (no tenant scope needed) | Plans, Add-ons, Platform Banners, Entitlements, Platform Settings | `/v1/plans`, `/v1/add-ons`, `/v1/platform-banners` | Platform-wide config — manages subscriptions, pricing, banners for ALL tenants |
| **Platform-tenancy** (user management) | Platform Users | `/v1/users/owners`, `/v1/tenants?ownerId=X` | Superadmin manages owners & their tenants — explicit ownerId/tenantId params |
| **Tenant-scoped** (must use tenantContext) | Branches, Notifications, Stock, Inventory, POS | `/v1/branches?tenantContext=X` | Always live in a single tenant context |
| **Audit** (platform-wide, clears tenant context) | Activity Log, Login History, Notification Logs, Impersonation Logs | `/v1/activity-log`, `/v1/login-history` | **Must NOT inherit stale X-Tenant-Id from topbar picker** |

**Key insight:** Platform-level entities (plans, banners, add-ons) don't use `tenantContext` at all — they are inherently platform-wide. Superadmin sees all. This is CORRECT.

### 2. Branch Fetching (useBranches Pattern)
Scan ALL `useBranches()` calls for `tenantContext` compliance:
```bash
grep -rn 'useBranches' apps/admin/src/ --include='*.tsx' --include='*.ts' | grep -v node_modules | grep -v '.d.ts' | grep -v '__tests__' | grep -v 'import '
```

For each occurrence, check:
- Does it have `tenantContext` in options?
- Does it use the standard hook (NOT a local wrapper)?
- Is the data unwrap correct? (Standard hook returns `{ data: { data: [] } }`, NOT array directly)

**Local wrapper detection:**
```bash
grep -rn 'function useBranches' apps/admin/src/ --include='*.tsx' --include='*.ts'
# Should return ONLY the standard definition in branches.hooks.ts
```

**Known different hook:** `platformUsers.hooks.ts` defines `useBranchesByTenant(tenantId)` — this calls `platformUsersApi.getBranchesByTenant(tenantId)` with an explicit tenantId param. Used for superadmin drill-down (owner → tenants → branches). NOT a bypass.

See `references/branch-fetching-tenant-scope-audit.md` for the full fix pattern.

### 3. Sidebar Structure (buildPlatformLayout)
Check `apps/admin/src/hooks/useSidebarConfig.ts` — the `buildPlatformLayout()` function.

Expected superadmin sidebar groups (LD-S9-D per PLATFORM_MODULE_BOUNDARY_CONTRACT §2):
| # | Group | Items |
|---|-------|-------|
| 0 | Platform Dashboard (ungrouped) | `platform.dashboard` |
| 1 | Tenants | `system.tenants`, `platform.tenantDomains`, `platform.users` |
| 2 | Commercial | `billing.plans`, `billing.addOns`, `billing.entitlements` |
| 3 | Billing | `billing.subscriptions`, `billing.trials`, `finance.payments` |
| 4 | Marketing | `platform.banners` |
| 5 | Support & Audit | `system.supportTickets`, `system.activityLog`, `system.loginHistory`, `system.notificationLogs`, `system.impersonationLogs` |
| 6 | Settings | `system.settings` → `/settings/platform` |

Verify:
- All items gated by `permissions.includes(item.requiredPermission)` ✅
- L1.b gate: `item.platform === true && !isSuperadmin → false` ✅
- `isPlatformLayout: true` toggles sidebar styling

### 4. Breadcrumbs — Full Page List
Check ALL superadmin pages for `PageBreadcrumb`:
```bash
find apps/admin/src/app -name 'page.tsx' -path '*/platform*' -o -name 'page.tsx' -path '*/plans*' -o -name 'page.tsx' -path '*/entitlements*' -o -name 'page.tsx' -path '*/add-ons*' > /tmp/superadmin-pages.txt
```

Full verified list (2026-06-12 — 13/13 pages all present):
| Page | Breadcrumb | Status |
|------|-----------|--------|
| `/platform/users` | `Platform Users` | ✅ |
| `/platform/users/[id]/edit` | `Platform Users > ...` | ✅ |
| `/plans` | `Paket` | ✅ |
| `/plans/compare` | `Paket > Perbandingan` | ✅ |
| `/plans/new` | `Paket > Buat Paket` | ✅ |
| `/plans/[id]/edit` | `Paket > ...` | ✅ |
| `/platform-banners` | `Platform Banners` | ✅ |
| `/platform-banners/new` | `Platform Banners > Buat Banner` | ✅ |
| `/platform-banners/[id]/edit` | `Platform Banners > ...` | ✅ |
| `/add-ons` | `Add-Ons` | ✅ |
| `/add-ons/new` | `Add-Ons > ...` | ✅ |
| `/add-ons/[id]/edit` | `Add-Ons > ...` | ✅ |
| `/entitlements` | `Entitlements` | ✅ |

### 6. Per-Feature Frontend Data Flow Verification (NEW — 2026-06-12)

After verifying structure (sidebar, breadcrumbs, guards), verify each feature's **complete data flow** — this is what the PM explicitly asked for: "sudah cek fetching data di frontend? satu per satu? apakah parsingnya betul? data tampil sesuai?"

**For each superadmin feature, trace:**

```
useQuery hook → API endpoint → type → data.data unwrap → component render → user interaction
```

**8 features to verify:**

| # | Feature | Hook | Endpoint | Scoping |
|---|---------|------|----------|---------|
| 1 | Platform Users | `useOwners()` | `GET /v1/users/owners` | Platform-level, backend guard |
| 2 | Plans | `usePlans()` | `GET /v1/plans` | Platform-wide (no tenant scope) |
| 3 | Platform Banners | `usePlatformBanners()` | `GET /v1/platform-banners` | Platform-wide |
| 4 | Add-ons | `useAddOns()` | `GET /v1/add-ons` | Platform-wide |
| 5 | Entitlements | `usePlans()` | `GET /v1/plans` | Platform-wide (reads plan features) |
| 6 | Monitoring | `TenantHealthView` | Platform-level | Permission-gated |
| 7 | Audit Pages (×4) | `useActivityLogs()`, etc. | `/v1/activity-log`, etc. | PlatformAuditPage wrapper |
| 8 | Platform Settings | `usePlatformSettings()` | `GET /v1/settings/platform` | Blocked in Support Mode |

**Key verification per feature:**
1. **Data fetch:** Is the hook calling the correct endpoint? Is `enabled`/`tenantContext` correct?
2. **Parsing:** Is `data.data` unwrapped correctly? Does the hook return `{ data: { data: [] } }` or `{ data: [] }`?
3. **Display:** Are all fields accessed with optional chaining? (`user.roles?.[0]?.role?.name`)
4. **Interaction:** Search works? Pagination works? CRUD works?

**Pitfall: `useBranchesByTenant` ≠ `useBranches`**
- `platformUsers.hooks.ts` defines `useBranchesByTenant(tenantId)` — different hook for drill-down (owner → tenants → branches)
- Calls `platformUsersApi.getBranchesByTenant(tenantId)` which passes tenantId as explicit query param
- NOT a bypass — this is for superadmin user management, not operational branch fetching

**Pitfall: Platform-level entities don't use `tenantContext`**
Plans, Add-ons, Platform Banners, Entitlements, Platform Settings are **inherently platform-wide** — they don't need `tenantContext` because they are NOT per-tenant. Superadmin manages them for ALL tenants. This is CORRECT by design.

### 7. UI/UX Guards
Verify each platform page uses the correct wrapper:
- `WithPlatformPermission` — for platform-level pages
- `PlatformAuditPage` — for audit/activity pages (login-history, activity-log, notification-logs, impersonation-logs)
- `WithPermission` — for general permission checks

### 8. PlatformAuditPage + usePlatformAuditScope (CRITICAL)
`PlatformAuditPage` is the wrapper for audit pages. It calls `usePlatformAuditScope()` which:

```tsx
// Clears stale X-Tenant-Id headers preventing cross-tenant leakage on audit pages
if (!isPlatformAuditRoute(pathname)) return;  // Only for audit pages
if (!isSuperadmin) return;                    // Only for superadmin
if (supportModeActive || activeImpersonation) return;  // Skip if in support/impersonation mode
clearStalePlatformAuditHeaders();              // Clears X-Tenant-Id
```

**This is the defense against BUG-2**: Superadmin who navigates from a tenant page (with active X-Tenant-Id) to an audit page would see only that tenant's audit data without this guard. The component auto-cleans the header on navigation.

## Audit Report Format

```markdown
### Ringkasan Final
| Aspek | Status | Score |
|---|---|---|
| Branch Fetching | ✅ X/Y benar | % |
| Sidebar Structure | ✅/❌ | % |
| Breadcrumbs | ✅/❌ X missing | % |
| UI/UX Guards | ✅/❌ | % |
| Permission Gate | ✅/❌ | % |
| Feature Data Flow | ✅ X/8 verified | % |
| Overall | | % |

### Temuan yang Butuh Action
| # | Temuan | Severity | Effort |
|---|---|---|---|
```

## Execution Tips
- Use `execute_code` with multiple `terminal()` calls in parallel for efficient scanning
- Cache `useBranches()` results once — don't re-scan per dimension
- Present findings grouped by category, not by file
- Severity: MEDIUM for data leakage, LOW for missing breadcrumbs
- **Don't claim 8/8 verification if you only checked guards/routing but not data flow.** The PM distinguishes between "pattern correct" and "data actually flows correctly end-to-end."
- **Data flow = hook → API endpoint → data unwrap → component render → user interaction.** All 5 steps must be verified per feature.
