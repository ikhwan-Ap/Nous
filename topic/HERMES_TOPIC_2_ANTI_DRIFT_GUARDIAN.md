# HERMES_TOPIC_2 — Hermes sebagai Anti-Drift Guardian untuk LLM Besar

**Date:** 2026-06-10
**Status:** IN-ANALYSIS — Vision / Strategy Clarification
**Scope:** Hermes framework identity (BUKAN SaaS produk)
**Artifact:** TOPIC-2
**Parent:** HERMES_TOPIC series (docs/topic/)
**Triggered by:** PM clarification — "SaaS multi tenant adalah SaaS SmartPOS bukan untuk hermes & hermes-runtime. Hermes & hermes-runtime ada untuk saya membuat dan membantu saya dalam projek-projek saya. Hermes v2 mengunci self-implement dari kejatuhan karena project yang sangat banyak dan LLM yang sering lupa."

---

## 1. Identity Clarification (PENTING — Anti-Confusion)

### Apa yang BUKAN Hermes

| Salah persepsi | Kenyataan |
|----------------|-----------|
| Hermes adalah SaaS yang dijual ke orang lain | ❌ TIDAK. SaaS = SmartPOS (produk PM yang dijual), bukan Hermes |
| Hermes melayani multi-tenant user eksternal | ❌ TIDAK. Hermes = personal tool PM |
| Multi-project untuk akomodasi banyak user | ❌ TIDAK. Multi-project untuk PM yang punya banyak project sendiri |
| Hermes-runtime = service yang dijual | ❌ TIDAK. Hermes-runtime = Nous agent open-source untuk PM pakai |

### Apa yang ADALAH Hermes

| Aspek | Definisi |
|-------|----------|
| **Identitas** | Personal AI guardian untuk PM |
| **Tujuan utama** | Mengunci LLM besar (Nous, Xiaomi, Thinking, dst) dari **drift / halusinasi / "lupa"** |
| **User** | Hanya PM (1 orang) |
| **Project base** | Banyak project PM (SmartPOS, dan project lain di masa depan) |
| **Value proposition** | **Self-implement guardian** — LLM dipakai sebagai workhorse, Hermes pastikan output konsisten dengan source of truth |
| **Outcome** | Kalau berhasil → bisa di-launching sebagai **konsep baru di dunia AI** untuk penghematan token + anti-drift |

---

## 2. Problem yang Hermes Selesaikan (Core Pain)

PM sudah mengalami ini secara langsung di SmartPOS. Pola drift LLM:

```
Hari ke-1: User minta fitur A → LLM (Claude/GPT) implement A
Hari ke-3: User minta fitur B → LLM lain implement B, tapi diam-diam ubah A
Hari ke-7: User minta fitur C → LLM lain lagi, melupakan B, ubah A versi lain
Hari ke-14: User minta fitur D → tabrakan dengan A, B, C. Project chaos.
```

### Symptoms yang sudah dialami di SmartPOS

| Symptom | Evidence |
|---------|----------|
| C-013 stock divergence (3 source of truth berbeda untuk stock) | `archive/missions/C014_MISSION_PACKAGE.md`, divergence plan |
| C-014 RBAC audit (permission matrix inconsistent) | `archive/briefs/AGENT_BRIEF_SHORT_C014_W001.md` |
| C-015 RBAC redesign (drift dari C-014 menjadi total redesign) | `drafts/C-015-rbac-redesign.md` |
| Multiple notification arsitektur yang saling tabrak | `final_decision/notification_arsitektur.md`, `NOTIFICATION_SERVICE_ARCHITECTURE.md` |
| Module boundary blur (RBAC vs Sidebar vs Permission Surface) | `MODULE_KEY_AUDIT.md`, `MODULE_ALIGNMENT_AUDIT.md` |

Semua ini **bukan bug code**. Semua ini **drift karena LLM tidak punya source of truth yang locked**.

### Mitos "Context 1M Token"

PM: "context 1M okey 1M tapi faktanya apapun context 1M itu hanya tulisan. Realistisnya saat A berubah B berubah makin kompleks C ada A dilupakan dan halu tinggi"

**Fakta**:
- Claude 200K, Gemini 2M, GPT 128K → semua punya **attention degradation** di tengah-context
- "Lost in the middle" — info di tengah konteks **secara sistematik kurang diperhatikan** oleh LLM
- Reasoning quality drop drastis kalau konteks > 100K tokens
- Multi-turn → "compaction" yang menghilangkan detail awal

**Konsekuensi**: 1M context ≠ 1M useful context. **Source of truth harus deterministik, bukan bergantung di konteks LLM.**

---

## 3. Mekanisme Hermes Mengunci Drift

### A. Deterministic Source of Truth (sudah ada)

| File | Peran sebagai anti-drift |
|------|--------------------------|
| `FINAL_DECISIONS.md` | DEC-001..DEC-006 — PM-approved, tidak bisa diubah LLM |
| `AUTHORITY_ORDER.md` (per-project) | Hierarchy: PM > FINAL_DECISIONS > CONFLICT_MATRIX > ... > LLM |
| `CONFLICT_MATRIX.md` (per-project) | Daftar drift point yang sudah pernah terjadi, dengan resolusi locked |
| Policy Matrix P-001..P-013 | Hard-coded rules di `lib/policy-matrix.ts` |
| Mission Boundary | C-013/C-014/C-015 CLOSED, C-016 BACKLOG — LLM TIDAK BISA reopen |

### B. Reconcile MD vs Code (sudah ada)

`lib/reconcile.ts` — saat ada klaim di MD tentang RBAC/tenant/stock/payment, Hermes wajib **cek ke kode aktual** sebelum percaya. Verdicts:
- `CONFIRMED_BY_CODE` — MD sesuai code
- `MD_ONLY_UNVERIFIED` — MD klaim tapi code belum cek
- `CONFLICT_MD_VS_CODE` — drift detected → escalate
- `STALE` — MD ketinggalan

### C. Memory Trust Tier (sudah ada)

`lib/memory.ts` + `assistant_knowledge` table:
- **canonical** — PM decision, tidak bisa ditimpa LLM
- **curated** — clean summary, sudah di-review
- **metadata_index** — index file, low risk
- **llm_general** — output LLM, **lowest tier**, gampang dirombak

Saat LLM jawab, recall dari tier tertinggi dulu. LLM tidak bisa override canonical.

### D. Action Gate + Mission Boundary (sudah ada)

`lib/action-gate.ts` + `lib/mission-classifier.ts`:
- LLM minta create/update/delete → wajib lewat action_gate
- High-risk action → BLOCKED otomatis, escalate PM
- Mission di luar boundary → BLOCKED otomatis

### E. Composer Pipeline (sudah ada)

`lib/orchestrator.ts` + `lib/advisor-loop.ts`:
- Setiap LLM call dipisah peran (architect/planner/audit/reviewer)
- Multi-stage validation
- Critic gate sebelum jawaban final
- Escalation tier 0-3 (self-repair → user → PM review → BLOCKED)

---

## 4. Posisi Hermes-runtime (Nous) dalam Anti-Drift

Nous = **LLM client interface**. Tanpa Hermes:
- Nous panggil Xiaomi → jawab → done
- Tidak ada source of truth check, tidak ada reconcile, tidak ada policy gate
- Drift bebas terjadi

Dengan Hermes (MCP atau /v1):
- Nous panggil tool/endpoint Hermes
- Hermes inject context pack (authority + reconcile + workspace state)
- LLM internal Hermes (9router) jawab dengan governance
- Critic gate validasi
- Memory simpan dengan trust tier yang tepat
- Output ke user **konsisten dengan source of truth**

**Hermes-runtime IS the front door. Hermes IS the brain.**

---

## 5. Why TOPIC-0 + TOPIC-1 Penting untuk Anti-Drift

### TOPIC-0 (Multi-Project Isolation)
**Tanpa**: PM punya banyak project, semuanya share `activeProjectSlug` global → satu project drift bisa "tabrak" project lain. Cross-project hallucination.
**Dengan**: setiap project punya context lock sendiri. Project A tidak bisa mempengaruhi Project B.

### TOPIC-1 (Composer as LLM-Replacement)
**Tanpa**: Nous bypass Hermes → ngomong langsung ke Xiaomi → drift bebas
**Dengan**: Nous treat Hermes sebagai LLM → semua jawaban WAJIB lewat governance → drift terkunci

### Gabungan kedua TOPIC ini = **Anti-drift sempurna**

---

## 6. Long-Term Vision (Personal Tool, Bukan SaaS)

### Short-term (1-2 minggu): Multi-Project untuk PM
- TOPIC-0 Phase 1-3 selesai
- PM bisa switch antara project-project tanpa drift
- Source of truth per-project locked

### Mid-term (1-2 bulan): Composer-as-LLM Adoption
- TOPIC-1 dieksekusi
- Nous switch provider ke `hermes-v2`
- Plans yang mangkrak di-map ke context-pack (engine input)
- Anti-drift jadi default, bukan opt-in

### Long-term (3-6 bulan): Konsep Diluncurkan
- Setelah project-project PM production-ready
- Hermes konsep di-publikasi sebagai:
  - Blog post / paper: "Anti-drift LLM Guardian for Long-Lived Projects"
  - Open-source (atau model lain) sebagai contoh implementasi
  - Bukan untuk dijual sebagai SaaS — **tetap personal tool, tapi konsepnya share**

### Tujuan akhir konsep launching
- Mengurangi **waste token** karena LLM halu yang harus diulang berkali-kali
- Mengurangi **rework code** karena drift
- Mengurangi **dependency pada context 1M** yang ternyata cuma marketing
- Mengubah cara orang berpikir tentang LLM dari "lebih banyak context = lebih baik" jadi "lebih banyak governance = lebih baik"

---

## 7. What This Topic CONFIRMS

| Decision | Verdict |
|----------|---------|
| Hermes = personal tool | ✅ LOCKED |
| Hermes NOT SaaS | ✅ LOCKED |
| Multi-project = untuk PM (banyak project pribadi/client) | ✅ LOCKED |
| Multi-tenant (user lain) | ❌ NOT IN SCOPE |
| Hermes value = anti-drift untuk LLM besar | ✅ LOCKED |
| SmartPOS = produk PM yang akan SaaS (terpisah dari Hermes) | ✅ LOCKED |
| Hermes konsep dilaunching nanti = sebagai konsep, bukan service | ✅ LOCKED |

---

## 8. What This Topic REMOVES (Cancellation)

Hal yang **TIDAK** akan dikerjakan (sebelumnya dianggap perlu, ternyata tidak):

| Item | Status |
|------|--------|
| User authentication system | ❌ CANCELLED. Single-user (PM). API token cukup. |
| Per-user data isolation | ❌ CANCELLED. Single-user. |
| Billing / payment integration | ❌ CANCELLED. Bukan service yang ditagih. |
| Public registration/onboarding | ❌ CANCELLED. Bukan service untuk orang lain. |
| Multi-region deployment | ❌ CANCELLED. Single machine cukup. |
| Tenant offboarding (GDPR) | ❌ CANCELLED. No tenants. |
| Per-user rate limiting | ❌ CANCELLED. Global rate limit cukup. |
| Cloudflare public TLS | ⚠️ OPTIONAL — hanya kalau PM mau remote access |

**Implikasi**: Phase C, D, E di draft TOPIC-2 sebelumnya = SEMUA DICABUT.

---

## 9. What Stays in Scope (Multi-Project untuk PM)

| Item | Status |
|------|--------|
| Multi-project via `workspace_sessions` | ✅ TOPIC-0 Phase 1-3 |
| Per-project memory scoping | ✅ Extension TOPIC-0 |
| Per-project policy overlay | ⚠️ OPSIONAL — kalau policy satu project tidak applicable di project lain |
| Project switcher UI di Dashboard | ✅ Nice-to-have |
| Telegram per-project session (sudah ada) | ✅ |
| MCP per-project repo tools | ✅ TOPIC-0 Phase 3 |

---

## 10. Open Questions to PM

### Q1: Apakah project lain sudah ada di filesystem?
- Kalau YA → langsung bisa di-test TOPIC-0 multi-project
- Kalau BELUM → TOPIC-0 fokus ke satu project dulu, multi-project foundation siap untuk project berikutnya

### Q2: Apakah policy matrix (P-001..P-013) berlaku untuk semua project, atau khusus per-project?
- P-003 (autonomous BLOCKED), P-001 (bulk MD), P-002 (raw RAG) — **generic**, applicable universal
- P-005 (RBAC), P-007 (payment), P-008 (notification), P-009 (stock) — **project-specific**
- Saran: tag policy → `scope: global | <projectSlug>` di policy-matrix.ts

### Q3: Tujuan akhir Hermes setelah project utama launch?
- A. Hermes dipakai untuk project PM berikutnya
- B. Hermes diopen-source-kan sebagai konsep
- C. Hermes ditulis sebagai paper / blog post
- D. Kombinasi (A + B + C)
- **Rekomendasi**: D — tetap dipakai, tetap diceritakan

---

## 11. References

| Source | Relevansi |
|--------|-----------|
| `HERMES_TOPIC_0_PROJECT_CONTEXT_ISOLATION.md` | Multi-project foundation (untuk PM) |
| `HERMES_TOPIC_1_COMPOSER_AS_LLM_REPLACEMENT.md` | Composer-as-LLM untuk Nous adoption |
| `FINAL_DECISIONS.md` | Anti-drift authority |
| `lib/reconcile.ts` | Anti-drift mekanisme code |
| `lib/policy-matrix.ts` | Anti-drift rules |
| `lib/memory.ts` | Anti-drift memory tier |
| `docs/governance/HERMES_MISSION_BOUNDARY.md` | Anti-drift mission scope |

---

## 12. Changelog

| Date | Author | Change |
|------|--------|--------|
| 2026-06-10 | opencode | Draft awal: SaaS multi-tenant (SALAH PERSEPSI) |
| 2026-06-10 | opencode | **REVISI MAJOR**: PM clarification — Hermes = personal tool, SaaS = SmartPOS (terpisah). Hapus Phase C/D/E SaaS. Fokus ke anti-drift mission. |

---

**End of TOPIC-2 Document**
