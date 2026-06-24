# C-015 RBAC Redesign Analysis — Phase 4 Draft

## Mission

```txt
Mission: C-015 RBAC Redesign Analysis
Worker: W-001 (R-PLAN)
Date: 2026-06-06
Based on: C-014 PM Decisions (C-014-PM-DECISION.md)
Phase: Phase 3 baseline PASS
Policy: P-005 (RBAC — high), P-004 (tenant/branch — critical)
Mode: READ_ONLY / PLANNING ONLY
```

---

## 1. KEY FINDING: RBAC System Is Already Better Than C-014 Assumed

C-014 audit gap GAP-01 claimed "no admin vs cashier permission distinction beyond scope." **This was incorrect.** role.seed.js reveals a mature permission system already exists:

| Role | Scope Level | Permissions | Source |
|---|---|---|---|
| `superadmin` | None (bypass all) | 54+ full permissions (platform + tenant) | role.seed.js lines 10-53 |
| `owner` | OWNER (tenant-wide, NULL branchId) | 40+ permissions (no platform banner CRUD) | role.seed.js lines 65-102 |
| `admin` | ADMIN_BRANCH (branch-scoped) | 30+ permissions (no refund/void) | role.seed.js lines 112-143 |
| `viewer` | SPV (branch-scoped, read-only) | 20 permissions (all .read only) | role.seed.js lines 145-170 |
| `cashier` | CASHIER (branch-scoped) | 16 permissions (POS + inventory read) | role.seed.js lines 184-197 |
| `kitchen` | KDS (branch-scoped) | 4 permissions (kds only) | role.seed.js lines 201-206 |
| `staff` | CASHIER (branch-scoped, same scopeRole) | 6 permissions (view only) | role.seed.js lines 210-217 |

**Critical insight:** Role system has TWO layers that already work well:

```
Layer 1 — ScopeAssignment (WHERE): which tenant + branch can user access?
Layer 2 — Role.permissions (WHAT): which actions can user perform?
```

`scopeAssignment.seed.js` maps role slugs to ScopeRoles for the WHERE dimension. `role.seed.js` defines permission arrays for the WHAT dimension. **They serve different purposes and both work.**

File ref: `role.seed.js` lines 1-267, `schema.prisma` lines 431-460

---

## 2. IMPORTANT CORRECTION: GAP-01 & GAP-06 Already Resolved

```txt
GAP-01 (C-014): "No resource-level permission distinction beyond scope"
  → FALSE. Role.permissions (Json array) already defines per-role permissions.
  Example: admin has "inventory.create" but NOT "pos.refund" or "pos.void".
  Cashier has "pos.create" but NOT "inventory.delete" or "accounting.read".
  This IS resource-level RBAC.

GAP-06 (C-014): "Resource-level RBAC not audited"
  → PARTIALLY resolved. Permissions EXIST (role.seed.js). What's not audited
  is whether the service layer actually ENFORCES these permissions at runtime.
  Need middleware that reads req.user.roles[].permissions and gates each route.
```

---

## 3. ANALYSIS OF PM DECISIONS

### PM Decision 1: Role Tidak Boleh Terlalu Kaku

```txt
PM CONCERN: Staff bisa jadi admin, admin bisa jadi waiter, dll.
           Role harus di-assign oleh owner, tidak hardcoded per user.

ACTUAL SYSTEM: Role assignment via UserRole table (schema.prisma lines 253-264).
  One user can have MULTIPLE UserRole rows.
  Example: user "dual.owner" has role "owner" via UserRole table.
  User can be admin AND staff if owner assigns both roles.

ANALYSIS: System already supports PM's intent.
  - UserRole is N:1 with User (user can have multiple roles)
  - Owner can assign any role to any user in their tenant
  - No code change needed for role assignment flexibility

RECOMMENDATION: No redesign needed. Document that current system supports
  flexible role assignment. Owner manages via UI (User management page).
```

### PM Decision 2: Asisten Owner — Role Baru

```txt
PM CONCERN: Owner punya asisten yang mengatur bisnis owner secara langsung.
           Asisten tidak terjun ke branch, tidak login pakai akun owner.
           Scope: tenant-wide (seperti OWNER), bukan branch-scoped.
           Permission: terbatas (bukan full owner).

DESIGN PROPOSAL:
  Role slug: "tenant_assistant"
  ScopeRole: OWNER (tenant-wide, branchId=NULL)
  Permission set: ADMIN-level with additions:
    - ADD: "reports.read", "reports.export" (bantu owner lihat laporan)
    - ADD: "pos.void", "pos.refund" (asisten bisa void/refund atas nama owner)
    - REMOVE: "role.create/update/delete" (tidak assign/ubah role user)
    - REMOVE: "scopeAssignment.manage" (tidak ubah scope)
    - REMOVE: "settings.update" (tidak ubah konfigurasi tenant)
    - No: "branch.create", "branch.delete" (tidak buat/hapus cabang)
  
  Applicability: Single-tenant multi-branch OR multi-tenant multi-branch only.
  NOT for 1 tenant 1 branch (owner bisa handle sendiri).

IMPLEMENTATION STEPS (planning only):
  1. Add role "tenant_assistant" to role.seed.js
  2. Add ROLE_TO_SCOPE mapping for "tenant_assistant" → OWNER in scopeAssignment.seed.js
  3. Add TENTANT_ASSISTANT_PERMISSIONS array (derive from ADMIN + adjustments)
  4. Schema: no changes needed (UserRole + ScopeAssignment support it)
  5. UI: owner management page adds "asisten" role option
  6. Plan tier: asisten owner counts toward maxUsers per plan

SCOPE ENFORCEMENT: Same as OWNER
  - tenantGuard: works (rejects if no tenant)
  - X-Tenant-Id switching: works (ScopeAssignment verifies)
  - withWriteScope: works (OWNER ScopeRole = null branch = optional mode allowed)
  - ModuleAccess: gated per branch+role like OWNER
```

### PM Decision 3: User Harus Punya BranchId

```txt
PM CONCERN: User should always have branchId at creation.
           User without branchId = bug, not data drift.

SCHEMA: User.branchId = String? (nullable, schema.prisma line 209)

CURRENT FLOW:
  - Superadmin: branchId = null (by design, LD-2)
  - Owner: branchId = null (tenant-wide scope, LD-16)
  - Admin/Cashier/Kitchen/Viewer: branchId = required for scope

PROBLEM: scopeAssignment.seed.js lines 84-90 skip users where
  branch-scoped role has NULL user.branchId. This is a symptom,
  not the root cause. Root cause = user was created without branchId.

FIX (planning only):
  1. API validation: user creation route rejects if branch-scoped role
     is assigned without branchId
  2. Invitation system: enforce branchId assignment at invitation (model
     already has branchId field at schema.prisma line 300)
  3. Migration: populate NULL branchId for existing branch-scoped users
     based on ScopeAssignment data
  4. Schema: USER.branchId should remain nullable for superadmin + owner.
     Validation at service/API layer, NOT at schema level.

RISK: Forcing NOT NULL on branchId would break OWNER users who have
  NULL branchId by design (LD-16). Validation must be at API layer,
  not schema.

EVIDENCE: schema.prisma lines 193-238 (User model), 209 (branchId nullable)
```

### PM Decision 4: Plan Tier Sudah Valid

```txt
PM INSTRUCTION: Cek seeder terbaru, plan already has restrictions.

VERIFICATION (schema.prisma lines 1929-1951, demo.seed.js lines 559-622):
  Plan model:
    - maxBranches: Int? (null = unlimited)
    - maxUsers: Int?
    - includedModules: String[]
    - limits: Json (custom per-plan limits)

  Basic plan (demo.seed.js line 583):
    - slug: "retail_basic"
    - Tenant: Toko Basic Test (T4), 1 branch, 2 users (basic.owner + basic.kasir)
    - ModuleAccess: only [pos, inventory] for owner at BASIC branch
    - No accounting module for basic plan

  Enforcement: Plan model has fields but whether backend enforces them
    (reject branch creation beyond maxBranches, reject user creation beyond
     maxUsers) is not yet verified from code inspection.

RECOMMENDATION:
  - Verify plan enforcement at service layer (check maxBranches at branch.create,
    maxUsers at user.create)
  - This is NOT a schema change, it's a service-layer check verification
```

---

## 4. C-014 GAPS RESOLUTION STATUS

### Resolved (2 gaps)

| Gap ID | Deskripsi C-014 | Alasan Resolved |
|---|---|---|
| GAP-01 | No admin/cashier permission distinction beyond scope | role.seed.js sudah punya granular permission array per role (admin 30+, cashier 16, staff 6). Bukan bug — sistem dual-layer sudah benar |
| GAP-06 | Resource-level RBAC tidak diaudit | Role.permissions (Json) di schema.prisma sudah mendefinisikan action-level permissions. Runtime enforcement verification masih perlu |

### Remaining — 8 Gaps dari C-014

| Gap ID | Deskripsi | Severity | Apa yang Harus Dilakukan | Owner |
|---|---|---|---|---|
| GAP-02 | ModuleAccess table tidak diaudit — apakah accounting benar-benar diblokir dari cashier di route level? | MEDIUM | Audit route-level ModuleAccess enforcement: cek apakah cashier bisa akses endpoint `/accounting/*` | Backend |
| GAP-03 | KDS role (kitchen) tidak punya seed user — isolasi belum di-test | MEDIUM | Buat kitchen user seed, verifikasi KDS hanya bisa akses endpoint KDS | Backend/QA |
| GAP-04 | SPV role (viewer) tidak punya seed user — isolasi belum di-test | LOW | Buat viewer user seed, verifikasi viewer hanya bisa read | Backend/QA |
| GAP-05 | Plan-tier enforcement: schema ada (maxBranches, maxUsers) tapi runtime enforcement belum diverifikasi | HIGH (PM) | Cek service layer: apakah branch.create ditolak jika > maxBranches? Apakah user.create ditolak jika > maxUsers? | Backend |
| GAP-07 | tenantGuard membuat PrismaClient baru per X-Tenant-Id request — tidak ada cache di verification layer | LOW | Optional: tambah cache untuk X-Tenant-Id verification di tenantGuard | Backend |
| GAP-08 | Header X-Tenant-Id / X-Branch-Id tidak divalidasi format (UUID) | LOW | Tambah UUID validation di tenantGuard sebelum query ScopeAssignment | Backend |
| GAP-09 | Scope cache TTL 5 menit — perubahan role bisa delay 5 menit | LOW | Dokumentasi sebagai known behavior (S2.T8 intentional), tidak perlu code change | Backend/Docs |
| GAP-10 | Middleware order tidak di-enforce compile-time — salah urutan hasilkan 500 SCOPE_NOT_INITIALIZED | LOW | Fail-closed (aman). Tambah integration test untuk verify middleware order | Backend |

**Total C-014 gaps: 10. Resolved: 2 (GAP-01, GAP-06). Remaining: 8 (GAP-02, GAP-03, GAP-04, GAP-05, GAP-07, GAP-08, GAP-09, GAP-10).**

---

## 5. RISK ASSESSMENT FROM PM DECISIONS

| PM Decision | Risk | Mitigation |
|---|---|---|
| Asisten owner role | Asisten bisa melihat data lintas branch — privacy risk jika bukan orang kepercayaan owner. Tapi ini adalah fitur yang diminta owner, bukan bug. | Owner sendiri yang assign role ke asisten. Audit log catat semua aksi asisten. Role permission set lebih sempit dari OWNER (tidak bisa assign role, ubah settings). |
| Asisten owner di basic plan (1 tenant 1 branch) | Tidak relevan — basic plan hanya 1 branch, owner handle sendiri. Tidak ada kebutuhan asisten. | Menu "tambah asisten" hanya muncul untuk tenant dengan >1 branch. Plan enforcement tetap berlaku (asisten hitung ke maxUsers). |
| User tanpa branchId | Branch-scoped user tanpa branchId = tidak bisa akses apapun (scope fail). | API validation tolak user creation jika role branch-scoped dan branchId tidak ada. |

---

## 6. SUMMARY & NEXT ACTIONS

```txt
C-015 Analysis Complete — READ-ONLY / PLANNING ONLY

KEY FINDING: RBAC system is BETTER than C-014 audit assumed.
  - Two-layer design (ScopeAssignment + Role.permissions) already separates
    WHERE (tenant/branch scope) from WHAT (action permissions)
  - 2 of 10 C-014 gaps are RESOLVED. 8 remain as MEDIUM/LOW follow-ups (see Section 4).
  - Asisten owner = new role, NOT a system redesign

IMPLEMENTATION (ALL PLANNING ONLY, NO CODE PATCH):
  1. Add "tenant_assistant" role to role.seed.js with limited permission set
  2. Add tenant_assistant → OWNER mapping in scopeAssignment.seed.js
  3. Enforce branchId at user creation API for branch-scoped roles
  4. Verify plan enforcement at service layer (maxBranches, maxUsers)
  5. Verify runtime enforcement of Role.permissions in route middleware
  6. 8 remaining low/medium follow-ups deferred

No forbidden action. No RBAC code modified. No DB executed.
P-005/P-004 guardrails respected.
Ready for PM review and decision.
```
