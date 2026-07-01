# HANDOFF — Vendor-Client Posture + A8 Scope Split + Routing Unification

**Date:** 2026-06-07
**Branch:** main
**Status:** in-session edits, autonomous OFF, write_access false, executor wiring absent
**Tests:** 222/222 PASS | typecheck clean

---

## 1. Filosofi Hermes: Vendor-Client

Pertanyaan filosofis yang sudah lama mengambang akhirnya dijawab PM secara eksplisit dalam sesi ini, dan harus dibaca dulu sebelum perubahan teknis di bawah.

Analogi: **Hermes adalah vendor, PM adalah client.**

```txt
Dalam meeting nyata, vendor:
- menyiapkan dokumen, opsi, bukti, rekaman, persiapan teknis
- bersikap proaktif — bahkan ketika client (PM) belum bertanya
- mengingatkan client tentang keputusan yang pernah dibuat
- TIDAK memutuskan untuk client

Client (PM):
- menerima opsi + bukti
- bertanya, men-challenge, meminta klarifikasi
- mengambil keputusan akhir
- bertanggung jawab atas hasil
```

Implikasi konkret untuk arsitektur Hermes:

1. **Proaktif menyiapkan, bukan diam menunggu.** Context pack, persona PM, decision rationale, quiet assistant, evidence hits, dan A8 dry-run handoff semua adalah bentuk "persiapan vendor". Ini disengaja, bukan over-engineering.
2. **Tidak memutuskan.** PM gate tetap akhir. Executor wiring tetap absent. `HERMES_AUTONOMOUS_ENABLED=false` adalah default permanen sampai PM menentukan lain.
3. **Memori = vendor mengingat keputusan client.** Saat PM lupa pernah memutuskan apa, Hermes harus bisa menjawab dari memory + decision-rationale store, bukan re-debate ulang dari nol. Itulah yang dilakukan `quiet-assistant.ts` dan persona PM.
4. **Bukti sebelum klaim.** Vendor tidak boleh ngarang. Setiap jawaban dengan evidence path. Tidak ada evidence -> katakan "tidak cukup informasi", bukan menebak.

Konsekuensi pergeseran ini sudah mulai terjadi: composer runtime, tier LLM, mission boundary, context pack — semua adalah eskalasi sisi "persiapan vendor". Itu **emergent yang dikonfirmasi sebagai disengaja** dalam sesi ini.

---

## 2. Perubahan Teknis Sesi Ini

### 2.1 A8 Scope Semantics — Pisah `evidencePaths` vs `allowedPaths`

**Masalah:** Sebelumnya `HandoffProposal.scope.allowedPaths` diisi dari `pack.repo.selectedPaths` (yaitu hasil search). Itu mencampur dua hal yang seharusnya terpisah: "paths tempat evidence ditemukan" dan "paths yang diizinkan executor menyentuh".

**Solusi:**

```ts
// lib/handoff.ts
scope: {
  allowedPaths: string[];    // PM-declared whitelist (default [])
  forbiddenPaths: string[];  // policy + high-risk zones
  evidencePaths: string[];   // auto-derived dari search hits
}
```

Validator baru:
- `NO_SCOPE` kalau `responsePosture === 'handoff'` dan `allowedPaths` kosong (PM belum deklarasi)
- `SCOPE_DRIFT` kalau `allowedPaths` overlap dengan `forbiddenPaths`
- `NO_EVIDENCE` kalau `responsePosture === 'handoff'` dan baik `contextPaths` maupun `evidencePaths` kosong

API change: `buildHandoffProposal(pack, allowedPaths?: string[])`. Endpoint `POST /api/handoff` menerima field `allowedPaths: string[]` opsional di body.

**Test coverage:** 5 test di `handoff.test.ts` (sebelumnya 4). Tambahan: `handoff posture without PM-declared allowedPaths is NO_SCOPE`.

Catatan: executor wiring masih absent (`executionReadiness().ready` selalu false), jadi `allowedPaths` hari ini hanya berfungsi sebagai shape API yang benar. Saat executor wiring lahir nanti, semantics sudah bersih.

### 2.2 Unifikasi Routing — Orchestrator pakai `routeTask`

**Masalah:** Ada dua jalur LLM dengan logika pilih-role yang berbeda:
- `/api/compose` (advisor-loop) — pakai `task-router.routeTask().primaryRole`
- `/api/ask` (orchestrator) — pakai `pickRoleForIteration(intent, iteration, challenge)`

Risiko: pertanyaan sama bisa di-route ke model yang berbeda di dua endpoint.

**Solusi:** Orchestrator sekarang juga memanggil `routeTask` sebelum loop iterasi, lalu mapping `route.primaryRole` ke role orchestrator (`planner` | `reviewer` | `audit` | `executor`) via `mapRouteRoleToOrchestratorRole`. Override ini hanya diterapkan di iterasi pertama dan ketika tidak ada challenge — supaya backward-compatible: eskalasi reviewer→audit di iterasi 2+ tetap pakai `pickRoleForIteration` lama.

```ts
// lib/orchestrator.ts
const earlyRoute = routeTask({ userInput: question, mission: earlyMission, evidence: ..., memoryHit: false });
const routeRoleOverride = mapRouteRoleToOrchestratorRole(earlyRoute.primaryRole);
// ...
const iterationOverride = i === 1 && !challengeSignal ? routeRoleOverride : null;
const senior = await askSenior(..., intent, iterationOverride);
```

**Mapping table:**

```txt
route.primaryRole      orchestrator role
-------------------    -----------------
architect              audit       (deep reasoning -> strongest)
planner                planner
light_rag              reviewer    (light tier -> smaller model)
light_simple           reviewer
reviewer               reviewer
audit                  audit
executor               executor
memory|execution|null  null        (skip override, use legacy)
```

**Diuji secara tidak langsung** via existing routeTask tests (216-222) + orchestrator path tests. Tidak ada regresi.

---

## 3. Hard Guards Tetap

```txt
HERMES_RUNTIME_ENABLED=true     -> analysis_with_policy
HERMES_AUTONOMOUS_ENABLED=false -> P-003 tetap aktif (no autonomous execution)
writeAccess=false               -> tidak ada perubahan project code
executor wiring                 -> intentionally absent (handoff.ts:105)
```

`executionReadiness().ready` masih selalu false. Tidak ada perubahan terhadap kontrak keamanan A8.

---

## 4. Files Modified

```txt
architecture/scripts/hermes/lib/handoff.ts                 (scope split)
architecture/scripts/hermes/lib/__tests__/handoff.test.ts  (5 tests)
architecture/scripts/hermes/lib/orchestrator.ts            (route override)
architecture/scripts/hermes/hermes-v2-server.ts            (accept allowedPaths)
docs/handoffs/HANDOFF_2026-06-07_VENDOR_CLIENT_SCOPE_SPLIT_ROUTING_UNIFY.md
```

---

## 5. Yang Belum / Opsional (untuk sesi berikut)

```txt
- mission-classifier: pertimbangkan classifier LLM kecil (light_simple) sebagai gatekeeper
  selain regex. Tetap regex sebagai fallback. Trade-off: latency vs robustness terhadap
  bahasa kreatif ("gas C-016", "lanjut yang itu").
- redaction.ts: ASSIGNMENT_RE terlalu agresif. Tambahkan counter `redactedSecrets` per
  request ke observability sebelum tuning regex (lihat handoff sebelumnya).
- persona PM dinamis: 7 regex hardcoded di pm-persona.ts:103-111 -> pindahkan ke DB
  tabel pm_patterns supaya PM bisa edit tanpa rebuild.
- pm_patterns ALLOWED_PATHS list: saat executor wiring lahir, perlu mekanisme PM
  declare allowedPaths via UI/CLI dengan signature, bukan body request bebas.
```

---

## 6. Catatan Filosofis Penutup

Pergeseran "asisten read-only" -> "vendor proaktif" sudah eksplisit hari ini. Tapi posisi vendor TIDAK sama dengan posisi agent otonom. Vendor masih bekerja **untuk** client; agent otonom bekerja **bersama** atau **menggantikan** sebagian peran client.

Hermes ada di kuadran vendor proaktif: menyiapkan banyak hal, tapi tidak menekan tombol. Itu garis yang harus dijaga.

---

*Handoff selesai. PM tetap gate akhir. Vendor tetap menyiapkan.*
