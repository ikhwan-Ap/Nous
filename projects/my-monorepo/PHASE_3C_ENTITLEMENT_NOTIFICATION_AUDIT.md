# Phase 3C Business Control Surface Audit — Entitlement/Plan/Notification

## Scope

Risk-based runtime DB-only sample audit untuk: subscription status (my-status), plan quota (maxUsers/maxBranches), platform plan/addOn isolation, notification log access.

## Mode

```txt
phase=PHASE_3C_ENTITLEMENT_NOTIFICATION_CONTROL_SURFACE_AUDIT
runtime_api=true
sample_based=true (read + Prisma direct read, no write)
autonomous_fix=blocked
smartpos_code_change=none
```

## Why This Exists

Setelah tenant/branch/RBAC (3B) terbukti ok API-level, 3C membuktikan control surface bisnis yang lebih dalam:
1. Plan/entitlement mengatur kuota user dan branch,  
2. Subscription status menentukan apakah tenant bisa operasional,  
3. Notification logs hanya untuk platform (superadmin), bukan owner/kasir.

Phase 3C small tapi penting agar tidak anggap `basic.owner` tanpa subscription sebagai bug isolasi.

## Evidence Sources

| Source | Role |
|---|---|
| apps/backend/prisma/seed/demo.seed.js | Seed tenant + user + subscription |
| apps/backend/src/modules/subscription/subscription.controller.js | my-status endpoint |
| apps/backend/src/modules/subscription/subscription.service.js | my-status logic |
| apps/backend/src/modules/entitlement/entitlement.service.js | canAddBranch/canAddUser/getTenantEntitlements |
| apps/backend/src/modules/plan/plan.routes.js | Plan CRUD platform-only |
| apps/backend/src/modules/addOn/addOn.routes.js | AddOn CRUD platform-only |
| apps/backend/src/modules/notifications/notificationLog.routes.js | Notification log platform-only |
| projects/my-monorepo/test/phase3c-business-control-surface-audit.cjs | Runtime audit script |
| projects/my-monorepo/phase3c_business_control_surface_audit_report.json | Runtime evidence |

## Key Architecture Findings

### Subscription my-status

- **Kontrak**: return `{status, trialEndsAt, daysRemaining}` — tidak return plan name atau tenantId.
- **Source**: `subscription.service.js:42 getMySubscriptionStatus()`.
- **No subscription**: return `{status: null, trialEndsAt: null, daysRemaining: null}`.
- **yuni.owner/budi.owner**: TERSUBSCRIBE (TRIAL status, 14 hari tersisa).
- **basic.owner**: TIDAK PUNYA subscription record. `subscription.seed.js` menyasar `retail_basic`, tapi `basic.owner` tidak ada entry — seed data gap, bukan bug backend.

### Plan quota (entitlement)

- **Formula**: `canAddUser` reads `plan.maxUsers` (bisnis plan) + addOn extra-user extras.
- **basic tenant**: 2 user, retail_basic plan maxUsers=2, penuh, tidak boleh tambah user.
- **retail tenant (toko-berkah-jaya)**: 7 user, plan maxUsers probably 10 (unlimited?), 3 branch, maxBranches=5.
- **Backward compat untuk tenant tanpa subscription**: free tier default maxBranches=1, maxUsers=3.

### Notification logs

- **Route**: `notificationLog.routes.js:15` → `kind: "platform"`, permission `notification.read`.
- **Hanya superadmin** dapat membaca notification logs.
- **Owner/kasir**: return 403 — perilaku yang benar.

### Platform plan/addOn isolation

- Plan CRUD `kind: "platform"` → owner/kasir 403, sesuai ekspektasi.
- AddOn CRUD `kind: "platform"` → owner/kasir 403, sesuai ekspektasi.

## Risk Considerations

| Risk | Level | Notes |
|---|---|---|
| basic.owner tidak punya subscription di DB | low | bukan bug isolasi di backend; seed data gap. `/my-status` return null adalah perilaku yang benar untuk tenant tanpa subscription. |
| Subscription status null bisa dibaca sebagai "blocked" oleh frontend | low | Frontend mungkin perlu cek apakah tenant punya subscription record, atau fallback ke plan default. Bukan concern 3C audit kali ini. |
| Entitlement quota enforcement lemah jika entitas dibuat manual via DB | medium | `canAddBranch`/`canAddUser` hanya dicek saat create endpoint, bukan saat direct DB insert. |

## What's Covered vs Not

| Check | Result | Level |
|---|---|---|
| my-status for subscribed tenants (yuni, budi) | PASS | API |
| my-status for tenant without DB subscription (basic) | PASS (null is valid contract) | API |
| User quota basic tenant (2 users, max 2) | PASS | DB |
| Branch quota basic tenant (1 branch, max 1) | PASS | DB |
| Branch quota retail tenant (3 branches, max 5) | PASS | DB |
| Platform plan read by owner → 403 | PASS | API |
| Platform addOn read by owner → 403 | PASS | API |
| Notification log read by owner → 403 | PASS | API |
| Notification log read by cashier → 403 | PASS | API |
| Actual notification log data per tenant | NOT IN 3C | Belum ada log data di seed DB |
| Notification template management | NOT IN 3C | Platform-level, tidak menyentuh tenant |
| Entitlement invalidation on subscription change | NOT IN 3C | Butuh simulasi subscription update |
| Add-on creation impact on quota | NOT IN 3C | Membutuhkan write test. |

## Mitigation Strategy

### Safe Now

1. Gunakan 3C report sebagai baseline bukti entitlement/notification API contract.
2. Pastikan `basic.owner` dapat subscription record (minta seed ulang jika perlu frontend smoke).
3. Jangan buat notifikasi write channel tanpa approval.

### Saat Perubahan

| Area | Action |
|---|---|
| Plan maxUsers/maxBranches berubah | Run ulang quota check |
| Subscription my-status contract berubah | Cek semua owner bisa baca status |
| Notification log route ganti kind | Audit ulang platform isolation |
| AddOn baru ditambahkan | Cek quota recalculation |

## Gate Verdict

```txt
PHASE_3C_ENTITLEMENT_NOTIFICATION_AUDIT=BASELINE_PASS_SAMPLE_BASED_NOT_FULLY_VERIFIED
confidence=medium_high_sample_only
```

Note: basic.owner tidak punya subscription record (seed data gap), dan notification logs belum ada data actual untuk diverifikasi per-tenant. Isolasi platform-level dan entitlement quota behavior sudah sesuai kontrak VIA SAMPLE (3 tenants, 4 users, 11 checks), BUKAN verifikasi menyeluruh semua plan tier, add-on, subscription lifecycle, atau entitlement invalidation edge case.

## Next Recommendation

```txt
1. Minta keputusan PM apakah Phase 3 sudah cukup untuk promosi ke Phase 4 policy matrix draft, atau ada area tambahan.
2. Jika setuju Phase 3 sudah ok, gunakan 3A+3B+3C sebagai baseline bukti untuk draft Phase 4 Risk Policy Matrix.
3. Jangan jalankan full RAG, auto-fix, atau autonomous action tanpa approval.
```
