# Branch Fetching Tenant-Scope Fix Pattern

## FINAL STATUS: 33/33 FILES — ALL CLEAN ✅ (2026-06-12)

Zero `useBranches()` calls remain without proper `tenantContext` or `enabled` guard. Zero local `useBranches()` wrappers remain.

## Established Fix (validated across 33 files)

### The Pattern
Every component that calls `useBranches()` MUST pass `tenantContext` so branches are scoped to the current tenant, NOT fetched globally.

**Before (UNSAFE):**
```tsx
const { data: branchesData } = useBranches({ limit: 100 }, { enabled: canAllBranches });
// or
const { data: branchesData } = useBranches();  // no context at all
```

**After (CORRECT):**
```tsx
const tenantId = useAuthStore((s) => s.tenantId);
const { data: branchesData } = useBranches({ limit: 100 }, { tenantContext: tenantId ?? undefined });
```

### Key Files — All Fixed
| File | Fix Type | Date |
|------|----------|------|
| DowngradeWizard.tsx | Added `tenantContext: tenantId` | 2026-06-10 |
| ProductImportWizard.tsx | Added `tenantContext: tenantId` | 2026-06-10 |
| InventoryProductsTab.tsx | Replaced `enabled: canAllBranches` with `tenantContext` | 2026-06-10 |
| TransactionsList.tsx | Replaced `enabled: canAllBranches` with `tenantContext` | 2026-06-10 |
| **NotificationsSettingsTab.tsx** | **Deleted local `useBranches()` + data unwrap** | **2026-06-12** |
| CashierPOS.tsx (×2) | Had tenantContext | pre-existing |
| BranchRequiredBlocker.tsx | Added tenantContext | batch fix |
| KdsLauncher.tsx | Added tenantContext + enabled | batch fix |
| BranchContextSelector.tsx | Added tenantContext + enabled | batch fix |
| BusinessLocationDropdown.tsx | Added tenantContext + enabled | batch fix |
| LocationHub.tsx | Added tenantContext | batch fix |
| BranchPicker.tsx | Added tenantContext | batch fix |
| BranchScopeCards.tsx | Added tenantContext | batch fix |
| useBranchContext.ts | Already correct (superadmin-aware) | verified |
| usePageContextScope.ts | Already correct | verified |
| AccountingDashboard.tsx (×2) | Added tenantContext | batch fix |
| AccountingPeriodsTable.tsx | Added tenantContext | batch fix |
| ChartOfAccountsTable.tsx | Added tenantContext | batch fix |
| JournalEntriesTable.tsx | Added tenantContext | batch fix |
| BranchesTable.tsx | Conditional tenantContext | batch fix |
| AddOnsView.tsx | Added tenantContext | batch fix |
| InventoryCategoriesTab.tsx | Added tenantContext | batch fix |
| ProductForm.tsx | Added tenantContext | batch fix |
| ProductStep.tsx | Added tenantContext | batch fix |
| ModuleAccessMatrix.tsx | Added tenantContext | batch fix |
| ModuleAccessScopedView.tsx | Added tenantContext | batch fix |
| FinancialReport.tsx | Added tenantContext | batch fix |
| ScopeAssignmentTab.tsx | Added tenantContext | batch fix |
| StockTransferForm.tsx | Added tenantContext | batch fix |
| UserForm.tsx | Added tenantContext | batch fix |

## Finding BFG-001: Local useBranches Wrapper Pattern

**Detection:**
```bash
grep -rn 'function useBranches' apps/admin/src/ --include='*.tsx'
```

**NotificationsSettingsTab.tsx — Full Fix (2026-06-12):**
1. Remove local `function useBranches()` definition
2. Add import: `import { useBranches } from "@/modules/branches/branches.hooks"`
3. Add import: `import { useAuthStore } from "@/store/auth.store"`
4. Add `const tenantId = useAuthStore((s) => s.tenantId)`
5. Change hook call: `useBranches(undefined, { tenantContext: tenantId ?? undefined })`
6. **CRITICAL data unwrap**: Local hook returned array directly, standard hook wraps in `{ data: { data: [] } }`. Must adjust:
   ```tsx
   // Before (local hook): const branches = useBranches() → branches is array
   // After (standard hook): const { data: branchesData } = useBranches(...)
   const branches = branchesData?.data ?? [];
   ```
   Downstream code using `branches.find(...)`, `branches.map(...)` continues to work.

## Audit Methodology

### Quick Check (30 seconds)
```bash
grep -rn 'useBranches' apps/admin/src/ --include='*.tsx' --include='*.ts' | grep -v node_modules | grep -v '.d.ts' | grep -v '__tests__' | grep -v 'import '
```
Every line should contain `tenantContext` or be an import/export/definition.

### Local Wrapper Detection
```bash
grep -rn 'function useBranches' apps/admin/src/ --include='*.tsx' --include='*.ts'
# Should return ONLY branches.hooks.ts (the standard definition)
```

### Known Different Hook (NOT a bypass)
`platformUsers.hooks.ts` defines `useBranchesByTenant(tenantId)` — this is a DIFFERENT hook for platform user management (drill-down from owner → tenants → branches). It calls `platformUsersApi.getBranchesByTenant(tenantId)` which passes tenantId as an explicit query parameter. NOT a bypass.

## Verification
```bash
cd apps/admin && npx tsc --noEmit  # TypeScript check — must be 0 errors
git diff --stat                      # Confirm only intended files changed
```

## Commits
- `25c1513`: 12 files changed, tenant-scoped branch fetching (+21/-14 lines)
- `f1b246b`: 34 files changed, enabled guards (+141/-17 lines)
- Additional uncommitted: 7 files, +20/-9 lines (2026-06-12 batch)
