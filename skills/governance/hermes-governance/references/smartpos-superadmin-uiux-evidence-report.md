# SmartPOS Superadmin UI/UX Audit — Evidence Report

**Date:** 2026-06-08
**Context:** Session discussing frontend code analysis for SmartPOS Superadmin panel
**User preference: Indonesian language**
**Project path:** `C:\Users\Ikhwan Jr\AppData\Local\Temp\opencode\my-monorepo-zip-backup\apps\admin\src\`
**Write access:** `false` (read-only analysis only)

---

## 1. Visual Consistency

**Finding ID:** VC-01
**Severity:** P2
**File path:** `modules/users/UsersTable.tsx`, `modules/tenant/TenantsTable.tsx`
**Line/function/component evidence:** `UsersTable.tsx` (header `bg-slate-50` tanpa container kartu) vs `TenantsTable.tsx` (baris 116: `bg-white rounded-2xl border border-border shadow-sm`).
**Claim:** Inkonsistensi styling container antar halaman daftar data.
**Impact:** Kelelahan kognitif pengguna, hierarki visual buruk, potensi tampilan rusak saat dark mode.
**Recommended fix:** Buat komponen wrapper `<DataTableCard>` dengan kelas standar (`bg-card text-card-foreground rounded-xl border border-border shadow-sm hover:shadow-md transition-shadow`).
**Category:** UI-only
**Backend verification needed:** No
**Confidence:** 95%

---

## 2. Card/List UX (Revised — NOT Table UX)

**Finding ID:** CU-01
**Severity:** P1
**File path:** `modules/branches/BranchesTable.tsx`, `modules/tenant/TenantsTable.tsx`
**Line/function/component evidence:** `BranchesTable.tsx` (baris 37-55) menggunakan card grid (`grid grid-cols-1 lg:grid-cols-2 gap-4`) tetapi **tidak ada pagination** — fetching `limit: 100`. Sebaliknya, `TenantsTable.tsx` sudah punya debounced search + pagination.
**Claim:** Tampilan card untuk data branch tidak memiliki pagination, search, atau filter yang konsisten dengan standar UX yang diinginkan.
**Impact:** Latensi tinggi saat load, ketiadaan filter/sort, pengalaman buruk saat data >= 100 item.
**Recommended fix:**
1. Buat `<PaginatedCardGrid>` wrapper: search bar di atas, grid card di tengah, pagination footer di bawah.
2. Ubah `limit: 100` menjadi `DEFAULT_PAGE_LIMIT = 10`.
3. Terapkan ke BranchesTable, UsersTable (card view), dan semua view superadmin lainnya.
**Category:** UI-only (multi-tenant/branch layout)
**Backend verification needed:** Yes (pastikan API branch support `offset`, `limit`, `q`, `sort`)
**Confidence:** 95%

---

## 3. Pagination/Search Performance

**Finding ID:** PS-01
**Severity:** P1
**File path:** `modules/users/UsersTable.tsx`, `modules/branches/BranchesTable.tsx`
**Line/function/component evidence:** `UsersTable.tsx` (baris 139): `onChange={(e) => setQuery(...)}` — **tidak ada debounce**. `BranchesTable.tsx` (baris 37): `useBranches({ limit: 100 })`.
**Claim:** Input pencarian memicu request API setiap ketikan (tanpa debounce), dan beberapa tabel mengambil data 50-100 baris tanpa pagination.
**Impact:** API spam menyebabkan lag UI, waktu muat lambat, memori tidak efisien untuk dataset besar.
**Recommended fix:**
1. Buat custom hook `useDebounce` atau gunakan pola `setTimeout` (seperti di `TenantsTable.tsx` — debounce 400ms).
2. Konstanta global `DEFAULT_PAGE_LIMIT = 10`.
3. Tambah komponen pagination ke BranchesTable.
**Category:** Data-fetching / UI-only
**Backend verification needed:** Yes (pastikan backend hormati `limit=10`)
**Confidence:** 95%

---

## 4. Fetching Context

**Finding ID:** FC-01
**Severity:** P1
**File path:** `modules/branches/BranchesTable.tsx`, `modules/roles/RolesTable.tsx`
**Line/function/component evidence:** `BranchesTable.tsx` memanggil `useBranches` tanpa meneruskan `tenantId` dari `useTenantContext()` secara eksplisit. Beberapa hook rel pada konteks global implisit.
**Claim:** Hook fetching data terkadang bergantung pada state global implisit daripada parameter konteks eksplisit (tenantId/branchId).
**Impact:** Risiko mengambil data tenant salah/stale saat navigasi cepat atau pergantian mode superadmin.
**Recommended fix:** Wajibkan semua data-fetching hook menerima `tenantId`/`branchId` dari `useTenantContext()` / `useBranchContext()` secara eksplisit.
**Category:** Data-fetching / RBAC-security
**Backend verification needed:** Yes (pastikan backend validasi isolasi tenant berdasarkan ID yang dikirim, bukan sesi saja)
**Confidence:** 85%

---

## 5. RBAC Leakage

**Finding ID:** RL-01
**Severity:** P0
**File path:** `app/(dashboard)/roles/page.tsx`, `store/auth.store.ts`
**Line/function/component evidence:** `/roles/page.tsx` (baris 9) hanya menggunakan `<WithPermission>`, **tidak ada** `<RequireTenantContext>`. `auth.store.ts` tidak memiliki `clearAllPageContexts()` saat superadmin keluar dari Support Mode.
**Claim:** Halaman scoped-tenant tidak memiliki guard konteks frontend eksplisit, dan state konteks halaman bertahan (stale) setelah superadmin ganti mode.
**Impact:** Risiko TINGGI kebocoran data — superadmin tidak sengaja melihat/mengubah data tenant yang salah karena konteks yang "bocor".
**Recommended fix:**
1. Bungkus halaman scoped-tenant dengan `<RequireTenantContext>`.
2. Tambah aksi `clearAllPageContexts()` di `auth.store.ts`, dipicu otomatis saat `isInSupportMode` berubah.
**Category:** RBAC-security
**Backend verification needed:** Yes (backend WAJIB validasi `tenantId` tiap request — jangan percaya state frontend)
**Confidence:** 90%

---

## 6. Superadmin Support Mode / Breadcrumb

**Finding ID:** SB-01
**Severity:** P1
**File path:** `components/layout/PageBreadcrumb.tsx`, `lib/page-context-registry.ts`
**Line/function/component evidence:** `PageBreadcrumb.tsx` (baris 64-70) selalu merender "Dashboard" sebagai root — tanpa logika kondisional untuk `isSuperadmin && !isInSupportMode`.
**Claim:** Breadcrumb tidak mencerminkan konteks keamanan saat ini (Platform Global vs Tenant Support Mode).
**Impact:** Disorientasi superadmin — risiko operasional tinggi karena tidak yakin sedang di pengaturan global atau tenant spesifik.
**Recommended fix:** Modifikasi `PageBreadcrumb` untuk baca `isSuperadmin` dan `isInSupportMode` dari `useTenantContext()`. Jika `isSuperadmin && !isInSupportMode`, ubah root dari "Dashboard" menjadi "Platform".
**Category:** UI-only / RBAC-security
**Backend verification needed:** No
**Confidence:** 95%

---

## Summary

| Finding | Severity | Category | Priority Order |
|---------|----------|----------|---------------|
| RL-01 — RBAC Leakage | P0 | RBAC-security | 1 |
| PS-01 — Pagination/Search | P1 | Data-fetching | 2 |
| SB-01 — Breadcrumb Context | P1 | UI-only / RBAC | 3 |
| CU-01 — Card UX | P1 | UI-only | 4 |
| FC-01 — Fetching Context | P1 | Data-fetching / RBAC | 5 |
| VC-01 — Visual Consistency | P2 | UI-only | 6 |

## Token Efficiency

- `mcp_hermes_governance_task_index` output: ~145K chars (~36-45K tokens per call)
- Prefer `governance_memory_search` for lighter queries
- Call task_index max 1x per session as "census"
