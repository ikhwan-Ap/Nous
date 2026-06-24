# F0 — Triage Gate (Verify Wiring, bukan Build Baru)

Status: READY_TO_EXECUTE (NEEDS_PM_GO)
Owner: opencode
Date: 2026-06-09
Parent: `HERMES_NOUS_CYCLE_MASTER_PLAN.md`
Mode: read-only verification dulu; perubahan kecil hanya jika gap ditemukan.

---

## 1. Koreksi penting vs audit agent lain

Audit (`audit_architecture/F0_EXECUTABLE.md`) bilang: tulis regex baru di SKILL.md.
ITU SALAH ARAH. Source sudah punya:

- `architecture/scripts/hermes/lib/small-talk.ts` — daftar greeting + matcher.
- `lib/__tests__/awareness.test.ts` — test: `hi/helo/haloo/halo!/pagi/bro/ok/sip` =
  small-talk; `halo cek role rbac` TIDAK ditelan matcher.
- `lib/orchestrator.ts` — handle small-talk (confidence 100, tidak ke domain guard).
- `lib/__tests__/intent.test.ts` — greeting pendek tidak dipaksa jadi intent.

Maka F0 = **verifikasi apakah jalur ini benar dipakai end-to-end dari Telegram/Nous,
dan benar mem-bypass LLM besar**. Kalau ya: F0 selesai dengan dokumentasi + test.
Kalau ada gap: perbaikan minimal (jangan duplikasi logic ke SKILL.md).

---

## 2. Tujuan

Pesan sapaan/meta (halo, ok, iya) tidak menabrak governance penuh + tidak memicu
LLM besar. Pesan project tetap masuk governance path.

---

## 3. Langkah verifikasi (read-only, urut)

1. Baca `small-talk.ts` penuh: konfirmasi daftar kata + fungsi `isSmallTalk` (atau setara).
2. Trace `orchestrator.ts`: di titik mana small-talk dicegat, dan apakah SEBELUM
   pemanggilan LLM (`askGeneralTech`/advisor).
3. Cek jalur masuk: apakah Nous (via MCP) atau telegram path memanggil
   `answerWithHermesV2` yang sudah punya small-talk guard? Atau ada jalur lain
   yang lewat begitu saja ke LLM?
4. Jalankan test yang ada: `npm test` (filter awareness/intent/orchestrator).
5. Catat: apakah small-talk = 0 LLM call? (cek `llmUsed` di return orchestrator).

---

## 3b. HASIL VERIFIKASI WIRING (2026-06-09, sudah dicek)

### Fakta yang ditemukan

| Jalur | Entry point | Small-talk guard? | Status |
|---|---|---|---|
| Dashboard `/api/ask` | `hermes-v2-server.ts:195,679` -> `answerWithHermesV2` | YA (`orchestrator.ts:490`) | OK |
| Dashboard `/v1/chat/completions` | `hermes-v2-server.ts:603,629` -> `answerWithHermesV2` | YA | OK |
| Telegram (TS legacy) | `telegram-assistant.ts:461` -> `answerWithHermesV2` | YA | OK (tapi legacy, dipensiun) |
| **Nous (MCP) -> `synthesize_with_role`** | `hermes-mcp-server.ts:472` -> `HERMES_LLM.chat()` LANGSUNG | **TIDAK ADA** | **GAP** |

### Bukti

- `orchestrator.ts:490`:
  `if (isSmallTalk(question) && !isFollowUp) { return {... llmUsed:false, confidence:100, awareness:'SMALL_TALK'} }`
  -> jalur orchestrator BENAR mem-bypass LLM untuk sapaan.
- `small-talk.ts`: matcher solid (term list + Fuse fuzzy threshold 0.35, max 3 kata,
  follow-up aware). Bukan dead code.
- 19 MCP tool TIDAK ada yang memanggil `answerWithHermesV2`. Nous menjawab via
  `synthesize_with_role` -> `HERMES_LLM.chat()` di `hermes-mcp-server.ts:472`
  TANPA guard small-talk.

### Interpretasi (penting)

- **Pintu Dashboard sudah aman** (small-talk = 0 LLM). F0 untuk dashboard = SELESAI,
  tinggal dokumentasi + test.
- **Pintu Nous/Telegram (gateway) BELUM aman di sisi MCP.** Pelindungnya saat ini
  hanya SKILL.md (aturan "classify dulu") — itu instruksi ke LLM, bukan guard kode.
  Artinya kalau Nous "lupa" aturan (persis masalah yang PM keluhkan), sapaan bisa
  tembus ke `synthesize_with_role` -> LLM. Ini cocok dengan gejala di log
  (token kebakar untuk hal ringan).

### Revisi acceptance F0 berdasarkan fakta

- [x] `small-talk.ts` terbukti dipakai di `answerWithHermesV2` (bukan dead code).
- [x] Dashboard path: sapaan -> `llmUsed=false`. (verified via kode)
- [ ] GAP: `synthesize_with_role` di MCP belum punya guard small-talk.
- [ ] GAP: tidak ada guard deterministik di sisi Nous (cuma SKILL.md).

### Perbaikan minimal yang diusulkan (F0 nyata)

1. Tambah guard `isSmallTalk()` di `hermes-mcp-server.ts` case `synthesize_with_role`
   (dan/atau `compose_context`): kalau small-talk -> return jawaban sapaan singkat
   deterministik, `llmUsed:false`, TANPA panggil `HERMES_LLM.chat()`. Reuse
   `isSmallTalk` dari `lib/small-talk.ts` (jangan duplikasi list).
2. (Opsional, lapis kedua) tegaskan di SKILL.md: sapaan/meta tidak perlu tool apa pun.

Ini perbaikan kecil (1 import + 1 if), bukan rewrite. Tetap reuse modul yang ada.

---

## 4. Acceptance Criteria (revisi setelah verifikasi)

- [x] `small-talk.ts` dipakai di jalur orchestrator (verified).
- [x] Dashboard: "halo"/"ok"/"pagi" -> `llmUsed=false` (verified via kode).
- [ ] MCP `synthesize_with_role`: small-talk -> 0 LLM (PERLU patch kecil).
- [ ] "cek stock" / "rbac cashier" -> tetap masuk governance (project path).
- [ ] Test awareness/intent/orchestrator PASS (`npm test`).
- [ ] Terdokumentasi: jalur Telegram -> Nous -> MCP -> (guard) -> orchestrator/synthesize.

---

## 5. Kemungkinan gap & perbaikan minimal

| Gap | Perbaikan minimal (bukan rewrite) |
|---|---|
| Nous/Telegram tidak lewat `answerWithHermesV2` | tambah panggilan small-talk guard di entry point, reuse fungsi yang ada |
| small-talk benar tapi tetap kirim ke LLM | pindahkan guard SEBELUM LLM call |
| daftar kata kurang (typo Indonesia) | tambah ke `small-talk.ts` (1 lokasi, bukan SKILL.md) |
| SKILL.md menyuruh `classify_project_context` untuk semua | tambah 1 aturan: skip untuk sapaan/meta |

---

## 6. Metric

- Token untuk greeting/meta: target ~0 (no LLM besar).
- Latency triage: < 50ms (deterministik).
- Baseline dicatat: token sebelum vs sesudah (kalau ada gap diperbaiki).

---

## 7. Rollback

- Feature flag bila ada perubahan: env toggle, default aman.
- Tidak ada perubahan destruktif; verifikasi read-only dulu.

---

## 8. Next

F0 PASS -> lanjut F1 (Project Bootstrap `project_brief()`). Plan F1 dibuat setelah
F0 diverifikasi (bertahap, sesuai arahan PM).

---

## 9. Changelog

| Date | Author | Change |
|---|---|---|
| 2026-06-09 | opencode | Buat F0 sebagai VERIFY WIRING (koreksi audit yang menyuruh tulis regex baru di SKILL.md). small-talk.ts sudah ada; F0 = verifikasi end-to-end + test. |