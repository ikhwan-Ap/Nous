# Svelte Component Refactoring Plan

**Date:** 2026-06-24
**Status:** ACHIEVED FOR MVP — shared components/utilities integrated; final cleanup optional
**Scope:** `src/components/shared/` + `src/components/tabs/` + `src/lib/utils/`

---

## Problem

14 tab components have massive code duplication:
- KPI/stats rows: 8 files copy-paste pattern identik
- Loading skeleton + error alert: semua 14 tab
- Pagination: 4 tab
- `severityBadge()` / `severityColor()`: 2 file (Alerts, Scanners) — **identical**
- `statusBadge()` / `getStatusBadge()`: 4 file
- `formatTime()` / `fmtMs()`: 5 file
- Confirm modal: 2 file
- Card + table wrapper: 10+ file

Estimated **~400-500 baris** bisa dihilangkan.

---

## Pre-existing Bug (Fix First)

**File:** `src/components/tabs/Workers.svelte:69`

```ts
// BROKEN — Svelte parser tidak bisa handle `?` di parameter
function formatTime(iso?: string) {
```

**Fix:** Ganti jadi `function formatTime(iso: string | undefined)` atau `function formatTime(iso: string = '')`.

## Reconciliation 2026-06-25

Achieved evidence:

- `src/lib/utils/badges.ts` exists and is imported by tab components.
- `src/lib/utils/format.ts` exists and is imported by tab components.
- Shared components exist: `LoadingSkeleton`, `ErrorAlert`, `StatsRow`, `StatsItem`, `Pagination`, `ConfirmModal`, `DataCard`.
- Tabs already import shared utilities/components: Alerts, Analytics, ControlRoom, Health, LlmMetrics, Scanners, Smoke, MemoryGraph, Chat.

Remaining optional cleanup:

- `StatusBadge.svelte` still exists.
- Some tabs still use `KpiCard` or local wrappers where appropriate.
- Final full visual smoke remains useful after future dashboard changes.

---

## Safety Rules

1. **Satu step = satu file baru ATAU satu file di-refactor** — jangan campur
2. **Build verification** setelah setiap step (`npm run build`)
3. **Tidak ganti behavior** — hanya pindah code, bukan ubah logic
4. **Fallback aman** — kalau ada error, revert file itu aja, step lain tetap jalan
5. **Existing props tetap sama** — consumer tidak perlu berubah kalau belum mau

---

## Step-by-Step Plan

### Phase 0: Fix Pre-existing Bug

| Step | Action | Risk |
|------|--------|------|
| 0.1 | Fix `Workers.svelte:69` — `iso?` → `iso: string \| undefined` | **LOW** — syntax fix only |

**Verify:** `npm run build` pass tanpa parse error.

---

### Phase 1: Pure Utility Functions (Zero Risk)

Bikin `src/lib/utils/` — file `.ts` murni, zero UI, zero Svelte.

| Step | File | Content |
|------|------|---------|
| 1.1 | `src/lib/utils/badges.ts` | `severityBadge()`, `severityColor()`, `statusBadge()`, `getLevelBadge()` |
| 1.2 | `src/lib/utils/format.ts` | `formatTime()` (relative), `formatClock()` (HH:MM), `fmtMs()`, `formatAge()` |

**Risk:** **NONE** — pure functions, tidak diimport siapapun sampai Phase 3.

**Verify:** `npm run build` (file baru belum diimport, jadi pasti aman).

---

### Phase 2: Shared UI Components (Low Risk)

Bikin component baru di `src/components/shared/`. Tidak mengubah file existing.

| Step | File | Props | Notes |
|------|------|-------|-------|
| 2.1 | `LoadingSkeleton.svelte` | `lines?: number` (default 2) | Skeleton bars |
| 2.2 | `ErrorAlert.svelte` | `message: string` | Alert error wrapper |
| 2.3 | `StatsRow.svelte` | `items: { label: string; value: string \| number; color?: string }[]` | KPI row |
| 2.4 | `StatsItem.svelte` | `label, value, color?, loading?` | Single stat cell (dipakai StatsRow) |
| 2.5 | `Pagination.svelte` | `page: number, totalPages: number, onchange: (p: number) => void` | Prev/Next |
| 2.6 | `ConfirmModal.svelte` | `open: boolean, title: string, message: string, onConfirm, onCancel` | Modal confirm |
| 2.7 | `DataCard.svelte` | `title?: string` (slot) | Card + card-body + overflow-x-auto wrapper |

**Risk:** **NONE** — file baru, tidak ada yang diubah.

**Verify:** `npm run build` (file baru belum diimport).

---

### Phase 3: Refactor Tabs (One at a Time)

Ini bagian yang mengubah file existing. **SATU PER SATU**, build check setelah masing-masing.

| Step | File | What Changes | Lines Saved (est.) |
|------|------|-------------|-------------------|
| 3.1 | `Alerts.svelte` | Import `badges.ts` + `format.ts` + `StatsRow` + `Pagination` + `ConfirmModal` | ~60 |
| 3.2 | `Scanners.svelte` | Import `badges.ts` + `format.ts` + `StatsRow` + `Pagination` | ~50 |
| 3.3 | `Analytics.svelte` | Import `StatsRow` | ~20 |
| 3.4 | `Health.svelte` | Import `StatsRow` + `badges.ts` | ~40 |
| 3.5 | `LlmMetrics.svelte` | Import `StatsRow` + `format.ts` + `Pagination` | ~30 |
| 3.6 | `ControlRoom.svelte` | Import `StatsRow` + `format.ts` + `Pagination` + `DataCard` | ~50 |
| 3.7 | `Smoke.svelte` | Import `StatsRow` | ~30 |
| 3.8 | `Storage.svelte` | Import `StatsRow` + `DataCard` | ~20 |
| 3.9 | `Bridge.svelte` | Import `DataCard` | ~10 |
| 3.10 | `Graphify.svelte` | Import `ConfirmModal` + `DataCard` | ~15 |
| 3.11 | `Workers.svelte` | Import `badges.ts` + `format.ts` + `DataCard` | ~30 |
| 3.12 | `MemoryGraph.svelte` | Import `StatsRow` | ~15 |
| 3.13 | `Chat.svelte` | Import `format.ts` | ~5 |

**Risk per step:** **LOW** — hanya ganti inline code → import. Logic tetap sama.

**Verify:** `npm run build` setelah SETIAP step.

---

### Phase 4: Cleanup

| Step | Action |
|------|--------|
| 4.1 | Hapus `StatusBadge.svelte` dari `shared/` (sudah ada `badges.ts` + belum dipakai siapapun) |
| 4.2 | Final full build + manual smoke test |
| 4.3 | Update plan ini jadi DONE |

---

## Rollback Strategy

Kalau ada error di step X:
1. `git checkout -- <file yang diubah>` — revert file itu aja
2. File baru di `src/lib/utils/` dan `src/components/shared/` **tidak perlu dihapus** — mereka tidak affect build kalau tidak diimport
3. Lanjut step berikutnya

---

## File Tree After Refactor

```
src/
├── lib/
│   ├── utils/
│   │   ├── badges.ts          ← NEW
│   │   └── format.ts          ← NEW
│   ├── api.ts
│   ├── stores.ts
│   ├── types.ts
│   └── queryClient.ts
├── components/
│   ├── shared/
│   │   ├── ConfirmModal.svelte  ← NEW
│   │   ├── DataCard.svelte      ← NEW
│   │   ├── ErrorAlert.svelte    ← NEW
│   │   ├── KpiCard.svelte       (existing, keep)
│   │   ├── LoadingSkeleton.svelte ← NEW
│   │   ├── MermaidDiagram.svelte (existing, keep)
│   │   ├── Pagination.svelte    ← NEW
│   │   ├── ProjectSwitcher.svelte (existing, keep)
│   │   ├── StatsItem.svelte     ← NEW
│   │   ├── StatsRow.svelte      ← NEW
│   │   ├── StatusBadge.svelte   (existing, may remove)
│   │   └── Toast.svelte         (existing, keep)
│   └── tabs/
│       └── (14 files — each ~15-60 lines shorter)
```

---

## Success Criteria

- [ ] `npm run build` passes after each step
- [ ] Zero behavior changes (UI looks identical)
- [ ] ~400+ lines removed across all files
- [ ] No new dependencies added
- [ ] All badge/format logic centralized in `src/lib/utils/`

---

## Decision Log

| Decision | Rationale |
|----------|-----------|
| `KpiCard` tetap ada | Bridge/Graphify/Storage pakai bentuk berbeda (individual card vs stats row). Bisa di-unify nanti kalau mau. |
| `StatsRow` + `StatsItem` terpisah | Lebih fleksibel — bisa dipakai tanpa wrapper card |
| `badges.ts` di `lib/utils/` bukan component | Pure functions, tidak perlu Svelte overhead |
| `StatusBadge.svelte` belum dihapus | Mungkin dipakai di luar tabs. Hapus di Phase 4 setelah verify |
| Tidak bikin `FilterBar` component | Cuma 3 tab pakai, pattern-nya beda-beda. Not worth it yet. |
