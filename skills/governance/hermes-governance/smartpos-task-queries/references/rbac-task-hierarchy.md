# SmartPOS RBAC Task Hierarchy

## Umbrella Tasks

### R-A2: PLATFORM RBAC DATA RECOVERY
- **Status**: PARTIAL (in_progress)
- **Owner**: smartpos
- **Scope**: Pemulihan dan pengerasan keamanan RBAC seluruh platform
- **Sections**:
  - A: Bug & data recovery (B01-B08, BUG-3 to BUG-8)
  - B: RBAC matrix (permission mapping per role)
  - C: Fetch-by-ID audit (tenantId guard on all ID-based endpoints)
- **Key fixes applied**:
  - 7 hook-before-guard anti-patterns fixed
  - 6 page guards: WithPermission → WithPlatformPermission
  - RBAC fetch leak fixes (race condition, hydration guard, etc.)
  - A3 findings (7 items) verified
  - A3-G5 notification-log tenantId fix
- **Blocker**: Manual browser smoke pending PM

### R-A3: SMOKE-UI-RECOVERY
- **Status**: REVIEW (in_progress)
- **Scope**: Backend API smoke + UI smoke + superadmin smoke
- **Backend smoke**: ✅ PASS (Support Mode, RBAC, tenant isolation)
- **Superadmin smoke**: ❌ 6 P0/P1 blockers
- **G5 Gate**: NOT CLOSED

## Child Tasks Under R-A2

### T0142: ROLE MODULE ACCESS HIERARCHY RECOVERY
- **Status**: REVIEW (in_progress)
- **Problem**: 19 platform/internal permissions could be assigned to tenant roles
- **Fix**: Added 19 perms to NON_TENANT_ASSIGNABLE_PERMISSIONS in permissionAssignablePolicy.js
- **Verification**: Backend 159/159 pass. Smoke: platform-perms→400 (blocked), legit→201 (allowed)
- **Blocker**: Pending PM review

### T0145: PERMISSION DATA BOUNDARY AUDIT
- **Status**: REVIEW (in_progress)
- **Problem**: P0/P1 data-boundary blockers from superadmin smoke
- **Issues**: mass fetch, tenant-domain pagination, platform users RBAC, add-on/plan safety
- **Blocker**: Continues under R-A2, pending smoke resolution

## Related Tasks

### T0141: PLATFORM SETTINGS SCOPE EXPANSION
- **Status**: SPLIT-READY
- **Split**: Agent-2 owns functional/RBAC/API + T0142 mapping; Agent-3 owns smoke/UI

## RBAC Permission Matrix (Key Roles)

| Resource | superadmin | owner | admin | cashier | kitchen | staff | viewer |
|----------|-----------|-------|-------|---------|---------|-------|--------|
| dashboard | R | R | R | R | R | R | R |
| settings | RU | RU | RU | - | - | - | - |
| tenants | * | RU | - | - | - | - | - |
| user | * | CRU(D) | CRU | - | - | - | - |
| role | * | * | * | - | - | - | - |
| pos | * | * | * | CRU | - | - | R |
| inventory | * | * | * | R | - | R | R |

## Hard Rules (from governance)
- No permission semantics change without PM
- No tenant isolation change
- No RBAC auto-fix
- No cashier access to Roles/Users/Settings/Module Access
- Sidebar visibility is UX, not security — backend/data-scope is authority
