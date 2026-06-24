# HERMES_TOPIC_1 — Composer Paradigm: Engine vs LLM-Replacement vs Metadata Source

**Date:** 2026-06-10
**Status:** IN-ANALYSIS — Paradigm Clarification (no code change yet)
**Scope:** Hermes framework (architectural identity)
**Artifact:** TOPIC-1
**Parent:** HERMES_TOPIC series (docs/topic/)
**Triggered by:** PM question — "kenapa composer tidak bisa digunakan atau hanya sebagai engine, padahal niat saya: composer = LLM yang bisa di-plug ke hermes-runtime. Justru engine sendiri harusnya = metadata yang di-input ke composer lewat evidence (plans yang belum selesai)"

---

## 1. Paradigm Question

PM menyodorkan **inversion mental model** yang penting:

> Lama (yang ada sekarang):
> - **Composer = Engine** (heart of Hermes)
> - **Evidence/Metadata = Input** ke engine
> - **LLM = Tool** yang dipanggil engine
>
> Baru (niat PM):
> - **Composer = LLM-Replacement** (di mata Hermes-runtime/Nous: composer IS the model)
> - **Evidence/Metadata = Engine** yang membentuk composer output
> - **LLM (Xiaomi/Thinking/ValueCombo) = Synthesizer** internal

Pertanyaan: arsitektur saat ini **support paradigma baru ini?** Kalau tidak, **apa yang harus diubah?**

---

## 2. Evidence: What "Composer" Actually Means in Current Code

### A. Composer-as-Engine (definisi sekarang)

| Komponen | File | Apa yang dilakukan |
|----------|------|---------------------|
| `context-pack.ts` | `lib/context-pack.ts` | Build pack: mission + repo + authority + evidence + trimmed |
| `task-router.ts` | `lib/task-router.ts` | Memutuskan role LLM (architect/planner/audit/reviewer/rag/light/general) by complexity |
| `advisor-loop.ts` | `lib/advisor-loop.ts` | Multi-stage pipeline (planner → reviewer → qa → audit) dengan tiered escalation |
| `critic.ts` | `lib/critic.ts` | Self-validation + escalation trigger |
| `orchestrator.ts` | `lib/orchestrator.ts` | End-to-end loop: parse → memory → search → role-loop → critic → learn |
| `synthesize_with_role` (MCP) | `hermes-mcp-server.ts:488` | Public entry point untuk Nous panggil composer dengan role tertentu |
| `compose_context` (MCP) | `hermes-mcp-server.ts:553` | Read-only routing plan |

**Behavior**: Hermes-runtime (Nous) panggil `synthesize_with_role(question, role)` lewat MCP. Composer membangun context pack, route ke 9router (Xiaomi/Thinking/ValueCombo), return jawaban. **Nous lihat composer = tool, bukan model.**

### B. LLM-Compatible Surface (sudah ada)

| File | Endpoint | Apa yang dilakukan |
|------|----------|---------------------|
| `hermes-v2-server.ts:603` | `POST /v1/chat/completions` | OpenAI-compatible. Model ID: `hermes-v2` |
| `hermes-v2-server.ts:599` | `GET /v1/models` | List model: `[{id: 'hermes-v2'}]` |

**Behavior**: Endpoint ini SUDAH bisa dipanggil oleh **client OpenAI apa pun** (n8n, Open WebUI, NextChat, LobeChat, dll). Hermes terlihat sebagai 1 model: `hermes-v2`. Internal-nya: composer route ke 1+ model 9router.

### C. Yang HILANG: Hermes-runtime tidak pakai endpoint `/v1/chat/completions`

Dari `config.yaml` Nous:
```yaml
provider: openai-api
model: Xiaomi
providers:
  openai-api:
    base_url: http://localhost:20128/v1   # <-- 9router LANGSUNG, bukan Hermes
    models:
      Xiaomi: openai/Xiaomi
```

**Nous bypass composer** — langsung ke 9router. Composer cuma di-call sebagai MCP tools (`synthesize_with_role`), bukan sebagai LLM provider.

Konsekuensi:
- Untuk pertanyaan biasa, Nous panggil Xiaomi langsung (cepat, murah, tapi NO governance)
- Composer hanya aktif ketika Nous SECARA EKSPLISIT panggil `synthesize_with_role` (tergantung Nous patuh AGENTS.md)
- **Posture leak**: kalau Nous "lupa" panggil MCP tools, jawaban bisa tanpa governance

---

## 3. Paradigm Shift Yang Diusulkan PM

### Skenario yang diinginkan PM

```
User → Telegram/n8n/Dashboard
         ↓
Hermes-runtime (Nous)
         ↓ (treats Hermes as just another LLM)
HTTP POST /v1/chat/completions { model: 'hermes-v2', messages: [...] }
         ↓
hermes-v2-server.ts:603
         ↓
Composer (orchestrator):
  1. Engine input: metadata + evidence + plans + workspace state
  2. Build context pack
  3. Route to internal LLM (Xiaomi/Thinking/ValueCombo)
  4. Critic + governance gate
  5. Return as OpenAI-compatible response
         ↓
Nous receive `hermes-v2` answer, treat as final
```

Di paradigma ini:
- **Composer = LLM** (dari sudut Nous)
- **Engine = metadata/evidence/plans** (yang di-inject ke composer)
- **LLM internal (Xiaomi dkk) = synthesizer**, tersembunyi dari Nous
- **Nous tidak perlu tahu MCP tools** untuk pertanyaan biasa — semua governance terjadi di balik `/v1/chat/completions`

### Konsekuensi Arsitektur

| Aspek | Sekarang | Paradigma Baru |
|-------|----------|----------------|
| Nous LLM provider | 9router langsung | Hermes `hermes-v2` (composer) |
| MCP tools | Mandatory call sebelum jawab | Optional (untuk task-specific lookup) |
| Governance enforcement | Persuasif (AGENTS.md prompt) | Deterministik (sudah di composer code) |
| Token efficiency | Bisa boros (Nous + Hermes 2x LLM call) | Lebih efisien (1 call ke composer, composer route internal) |
| Posture leak risk | Tinggi (Nous bisa skip MCP) | Rendah (composer = wajib dilewati) |
| Multi-project | Sulit (Nous tidak tahu project context) | Mudah (composer resolve via workspace_sessions) |

---

## 4. What's Holding This Back Today?

### A. Endpoint sudah ada, tapi belum diadopsi Nous
- `/v1/chat/completions` sudah live (port 8731) dengan model `hermes-v2`
- Hanya 1 tweak di `config.yaml` Nous yang dibutuhkan:
  ```yaml
  providers:
    hermes:
      base_url: http://localhost:8731/v1
      api_key: ${HERMES_V2_API_TOKEN}
      models:
        hermes-v2: openai/hermes-v2
  provider: hermes
  model: hermes-v2
  ```

### A1. CRITICAL GAP: Nous bypass composer (terverifikasi 2026-06-10)
- **Fakta**: Nous `config.yaml` saat ini pointing ke `base_url: http://localhost:20128/v1` (9router langsung)
- **Akibat**: Semua request Nous lewat ke Xiaomi/ValueCombo TANPA governance gate
- **Bukti**:
  - `hermes-mcp-server.ts:472` → `HERMES_LLM.chat()` langsung ke 9router
  - `synthesize_with_role` dijalankan tapi tidak lewat `answerWithHermesV2` (orchestrator)
  - `orchestrator.ts:490` (small-talk guard) TIDAK pernah di-call oleh Nous
  - `action_gate.ts` (safety gate) TIDAK pernah di-call oleh Nous
  - `task-router.ts` (routing complexity) TIDAK pernah di-call oleh Nous
- **Plan terkait**:
  - `HERMES_F0_TRIAGE_GATE_PLAN.md` — F0 sudah ada tapi belum ter-wire ke jalur Nous
  - `HERMES_NOUS_CYCLE_MASTER_PLAN.md` — F0 gap: synthesize_with_role tanpa guard small-talk

### B. Composer belum sepenuhnya self-contained
- Composer masih bergantung pada **9router** (Xiaomi/Thinking/ValueCombo) di balik layar — jadi composer bukan sumber jawaban, tapi orchestrator
- Itu OK kalau paradigmanya: "engine = metadata, composer = LLM-orchestrator yang memakai metadata"
- **Bukan masalah teknis — masalah klarifikasi mental model**

### C. Plans yang mangkrak yang RELEVAN ke composer-as-LLM

| Plan | File | Status | Relevansi ke paradigma baru |
|------|------|--------|------------------------------|
| Composer Mirroring (A1–A7) | `docs/plans/HERMES_COMPOSER_MIRRORING_PLAN.md` | A1–A6 done | A7 (OPENCODE_HANDOFF_TEMPLATE) belum |
| Composer Rev (A0/A2/A4/A6) | `HERMES_COMPOSER_REVISION_PLAN.md` | DONE 2026-06-08 | Workspace state foundation untuk multi-project |
| Hermes <-> Nous Cycle | `docs/plans/HERMES_NOUS_CYCLE_MASTER_PLAN.md` | DRAFT | F0–F4. Kalau composer = LLM, F0 jadi WAJIB (small-talk guard di synthesize) |
| F0 Triage Gate | `docs/plans/HERMES_F0_TRIAGE_GATE_PLAN.md` | READY | Patch small-talk guard di MCP — relevant kalau Nous tetap pakai MCP. Kalau Nous pindah ke /v1, guard ini di composer (orchestrator:490) sudah cukup |
| Learning Loop n8n | `docs/plans/HERMES_LEARNING_LOOP_N8N_INTEGRATION_PLAN.md` | DONE 2026-06-09 | Sudah jalan via /api/audit/events |
| Security Hardening | `docs/plans/HERMES_SECURITY_BACKUP_DEPLOY_HARDENING_PLAN.md` | LOCAL DONE | Prerequisite untuk SaaS (TOPIC-2) |
| Control Room v2 | `docs/plans/HERMES_CONTROL_ROOM_V2_SECURITY_GATED_PLAN.md` | LOCAL DONE | Dashboard endpoint sudah ada |
| n8n & UI/UX A-F | `docs/plans/PLAN_IMPLEMENTASI_N8N_UI_AF_2026-06-09.md` | A,B,C,D,F DONE; E deferred | Performance metrics charts untuk multi-project |

### D. Engine = "evidence dari plans yang belum selesai"
PM menyebut: "engine sendiri harusnya adalah metadata yang di-inputkan ke composer itu lewat hal-hal evidence yang sudah ada ada di plans yang belum selesai"

Translation: **plans yang mangkrak ITU SENDIRI ADALAH evidence**. Bukan obstacle.  
- A7 OPENCODE_HANDOFF_TEMPLATE → masuk ke `authority_docs` di context-pack
- F0–F4 roadmap → masuk ke `task_index` (already done)
- Clean/adjustment/revisi loop → metadata baru yang akan terbentuk
- PHP scanner → engine input baru (F4)

**Plans yang mangkrak ≠ kekurangan. Mereka adalah engine input yang belum dipetakan ke context-pack secara eksplisit.**

---

## 5. Roadmap (Paradigma Baru, Bertahap)

### Stage A — Setup Composer-as-LLM Surface (1-2 jam)
- ✅ Sudah ada: `/v1/chat/completions`, `/v1/models`
- ⬜ Test: Pakai client OpenAI generic (curl/Postman) panggil endpoint, verifikasi response valid OpenAI format
- ⬜ Validation: Header `X-Hermes-Session` propagation (TOPIC-0 Phase 1)

### Stage B — Nous Switch Provider (5 menit, di config.yaml Nous)
- Edit `config.yaml`: ganti `provider: openai-api` → `provider: hermes`
- Backup config.yaml dulu (PM gate)
- Smoke test: Telegram chat → routing lewat composer
- **Risk**: kalau composer error/down → Telegram chat mati. Mitigasi: tetap simpan `openai-api` sebagai `fallback_providers`

### Stage C — Engine Input Mapping (2-4 jam)
- Map plans yang mangkrak ke `context-pack.ts`:
  - `docs/plans/*.md` → tier `metadata_index` saat scan
  - `docs/topic/*.md` (folder baru) → tier `metadata_index` sebagai discussion context
  - Plans dengan status DRAFT/PENDING masuk ke `authority.pending_decisions[]`
- Tambah builder helper: `loadPendingPlans(hermesRoot): PlanRef[]`
- `context-pack.ts` inject ke `authority.pending_plans` (analog dengan `pm_decisions`)

### Stage D — Multi-Project Composer (depends on TOPIC-0)
- Saat composer dipanggil `/v1/chat/completions`, resolve session → project → load project-specific evidence
- Evidence path: `projects/<slug>/` (sudah ada di `repoStatus` resolution di `workspace-state.ts:62`)
- Per-project metadata index (separate `projects/<slug>/md_mapping/` jika ada)

### Stage E — Engine Self-Documentation (longer term)
- Composer return tidak hanya jawaban, tapi juga **explanation of evidence used**
- "Hermes mengandalkan plan X, decision Y, dan code Z untuk jawaban ini" — di `hermes.evidence` field response
- Sudah ada partially (`hermes.reconcile`, `hermes.footer`); perlu di-extend ke pending plans

---

## 6. Decision Points (PM Required)

### Q1: Apakah paradigma "Composer = LLM-Replacement" disetujui sebagai arah arsitektur?
- ✅ Ya → Stage A-B prioritas (composer jadi default jalur Nous)
- ❌ Tidak → Composer stay sebagai engine, MCP tetap jalur utama (status quo)
- **Rekomendasi**: ✅ Ya. Jalur OpenAI-compatible sudah ada, deterministik, lebih aman untuk SaaS (TOPIC-2)

### Q2: Apakah plans mangkrak (yang ada di `docs/plans/`) di-mapping ke context-pack sebagai engine input?
- ✅ Ya → Stage C dieksekusi
- ❌ Tidak → plans tetap referensi manual, tidak otomatis di-load
- **Rekomendasi**: ✅ Ya, tapi gated dengan tier `metadata_index` (bukan canonical). Plans yang masih DRAFT tidak boleh diperlakukan sebagai authority

### Q3: Apakah Nous langsung switch provider ke hermes-v2 atau dual-provider (fallback)?
- A. Langsung switch (radikal, cepat verify)
- B. Dual-provider dengan fallback (aman, slow rollout)
- **Rekomendasi**: B. `hermes-v2` primary, `openai-api` (9router direct) sebagai fallback kalau composer down

### Q4: Apakah TOPIC-1 dieksekusi setelah TOPIC-0, atau parallel?
- A. Setelah (TOPIC-0 phase 1-3 dulu, baru TOPIC-1)
- B. Parallel (TOPIC-0 phase 1-3 + TOPIC-1 Stage A-B bersamaan)
- **Rekomendasi**: A. TOPIC-0 dulu karena multi-project foundation harus ada sebelum composer-as-LLM pakai per-session evidence

---

## 7. Why This Matters (untuk visi SaaS)

Kalau composer benar-benar jadi LLM-replacement:
- **User SaaS** (orang lain) bisa pakai Hermes lewat OpenAI client biasa (n8n, NextChat, Open WebUI)
- Mereka tidak perlu setup Nous hermes-agent. Hermes = layanan
- Multi-tenant: per-user/per-org workspace_sessions → per-project context, otomatis terisolasi
- Pricing model: berbasis token + access tier (canonical vs metadata_index vs llm_general)
- Governance built-in: PM gate, policy matrix, audit ledger sebagai value-add

Tanpa paradigm shift:
- Hermes hanya useful untuk **kamu** dengan setup Nous lokal
- SaaS sulit karena setiap user butuh hermes-runtime sendiri
- Composer cuma tools, bukan service

---

## 8. References

| File | Section | Relevansi |
|------|---------|-----------|
| `hermes-v2-server.ts` | 599, 603 | `/v1/models`, `/v1/chat/completions` already exist |
| `hermes-mcp-server.ts` | 488, 553 | `synthesize_with_role`, `compose_context` (current paradigm) |
| `config.yaml` (Nous) | 1-10 | Current Nous provider = 9router langsung |
| `lib/context-pack.ts` | full | Engine = context-pack builder |
| `lib/orchestrator.ts` | full | Composer entry point |
| `docs/composer/REPO_CONTEXT_ENGINE_SPEC.md` | full | A4 spec |
| `docs/composer/WORKSPACE_STATE_EVENT_LISTENER.md` | full | A0 spec |
| `docs/plans/HERMES_NOUS_CYCLE_MASTER_PLAN.md` | sec 2 | "Yang perlu dibangun" = 3 gap nyata |
| `HERMES_TOPIC_0_PROJECT_CONTEXT_ISOLATION.md` | full | Prerequisite multi-project |
| `HERMES_TOPIC_2_SAAS_MULTI_TENANT.md` | full | Visi SaaS yang menjustifikasi TOPIC-1 |

---

## 9. Changelog

| Date | Author | Change |
|------|--------|--------|
| 2026-06-10 | opencode | Initial draft — paradigm clarification triggered by PM question |

---

**End of TOPIC-1 Document**
