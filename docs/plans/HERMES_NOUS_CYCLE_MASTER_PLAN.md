# Hermes <-> Nous Cycle — Master Plan
------------DRAFT BY PM --------
Status: REBASELINED 2026-07-03 — mostly superseded by implemented Hermes v2 lanes; active gaps listed in Section 0
Owner: PM (user) + opencode
Date: 2026-06-09
Rebaseline: 2026-07-03
Mode: Hermes runtime enabled for governed analysis; autonomous execution still PM/boundary gated

Scope: Menyatukan dua sumber:
1. Hasil diskusi PM <-> opencode (root `JS-Project/HERMES_NOUS_V2_MONITORING_2026-06-09.md`
   + `HERMES_NOUS_CYCLE_FLOW_PLAN_2026-06-09.md`).
2. Audit agent lain (root `JS-Project/audit_architecture/`).

Plan ini ditulis SETELAH uji source nyata (lihat Section 2). Banyak komponen
ternyata SUDAH ADA di kode — jadi mayoritas pekerjaan = verify + wire, bukan
build dari nol.

---

## 0. Rebaseline 2026-07-03

Deep check status against current code/docs:

| Area | Current status | Evidence | Next |
|---|---|---|---|
| F0 small-talk MCP guard | ACHIEVED | `architecture/src/mcp/tool-handlers.ts` imports `isSmallTalk()` and `synthesize_with_role` returns `llmUsed:false` before LLM call. | Move F0 references to achieved/stale note. |
| F1 `project_brief` | ACHIEVED | MCP has `project_brief`; AGENTS.md routes task/status questions to it. | No action. |
| F3 discussion capture / candidates | ACHIEVED as Phase 6 | `feedback_rules` supports `detect/detail/approve_new/approve_update/approve_supersede/edit/defer/retire/migrate_legacy/link_artifact`; DB table `decision_candidates` exists. | No action; plan moved achieved separately. |
| F2 auto-retrieval / metadata search | SUPERSEDED/PARTIAL | Current retrieval uses `compose_context`, `governance_memory_search`, repo tools, registry, Graphify evidence; no separate `metadata_search` plan needed. | Keep as architecture reference only. |
| F4 Graphify evidence | PARTIAL, tracked elsewhere | `docs/plans/partial/HERMES_GRAPHIFY_INTEGRATION_PLAN.md`; endpoints exist for status/tree/report/query/build/import. | Continue in Graphify partial plan, not here. |
| Clean/adjust/revisi loop | ACHIEVED 2026-07-03 | `diff-awareness.ts` classifies `clean`/`adjustment`/`revisi` and maps to feedback payload (`confirmation`/`correction`/`challenge`) via `diffLoopFeedbackInput()`. Context packs expose `repo.diffLoop`. | Optional DB auto-store hook can be wired later. |
| Architecture + Executor preset | ACHIEVED_BY_CONFIG 2026-07-03 | `config/pipeline-presets.json` overlay adds `architect` + `executor` to high/critical pipelines; `advisor-loop.ts` validates those roles and only executes executor stage with PM approval/scope. Built-in fallback remains conservative. | No action; keep executor PM-gated. |
| n8n live smoke | STILL_OPEN/PM live | Requires live services/env; not handled in this doc. | Keep PM/manual-gated. |

Conclusion: this master plan is no longer the active execution source. It should become reference after extracting the remaining active gaps above.

---

## 1. Verdict atas audit agent lain (ACCEPT / REVISE / REJECT)

Audit di `audit_architecture/` bagus sebagai konsolidasi, tapi terlalu agresif
melabeli "canonical/LOCKED" dan beberapa kesimpulan tidak cocok dengan source
terbaru. Verdict per poin:

| Poin audit | Verdict | Alasan |
|---|---|---|
| Redundansi 3 MD ~71% | ACCEPT | Benar, MD memang banyak overlap |
| Perlu single source of truth | ACCEPT | Benar, plan ini jadi induk |
| `FAILURE_MODE.md` (rollback per fase) | ACCEPT | Bagian paling matang, dipakai |
| Perlu plan executable + metric | ACCEPT | Dipakai (F0 executable) |
| Status `LOCKED`/`canonical` di PRINCIPLES.md | REVISE | Belum PM approve -> jadi CANDIDATE |
| Archive/hapus MD lama sekarang | REJECT | Belum matang; simpan sebagai raw reference |
| F0 = implement regex baru di SKILL.md | REVISE | `small-talk.ts` SUDAH ADA -> F0 = verify wiring |
| Composer -> Phase 5 (future total) | REVISE | Core SUDAH ADA -> verify/wire, bukan tunda |
| F3 capture = manual-only ("Hermes catat") | REVISE | Lawan prinsip PM (harus mandiri) -> auto-detect candidate + low tier |
| FLOW triage = regex/heuristik (Hermes only) | REVISE | Hermes tak punya fleksibilitas bahasa; Nous wajib ikut saat ambigu |
| Compress 91% (2453 -> 215 baris) | REVISE | Bagus untuk navigasi; tapi jangan hapus reasoning sebelum approve |
| Estimasi (F1=2-3h, F4=2-3bln) | REVISE | Belum cukup evidence; perlu discovery dulu |

---

## 2. Hasil uji source (fakta, bukan asumsi)

Diuji 2026-06-09 (read-only). Mengubah anggapan "perlu dibangun" jadi "verify/wire".

| Komponen | Klaim plan lama | Fakta di source | Sisa kerja |
|---|---|---|---|
| Right-sizing pipeline | "rapuh, bangun baru" | ADA: `advisor-loop.ts` `PIPELINE_PRESETS` (low/medium/high/critical) + `pickPipeline()` by riskLevel; overlay config already adds Architecture+Executor for high/critical | no action |
| Token-saving routing | "perlu dirancang" | ADA: `task-router.ts` `routeTask()` — memory hit conf>=85 = 0 LLM, light_simple, light_rag, architect | verify ter-wire ke chat |
| Triage greeting | "fitur F0 baru" | ADA: `small-talk.ts` + test (`hi/helo/halo!/pagi/ok/sip` = small-talk, conf 100, no domain guard) | verify bypass LLM || Context budget per role | "perlu" | ADA: `context-builder.ts` + `DEFAULT_BUDGETS` (architect 20K..general 8K) | reuse |
| Risk detection | "perlu" | ADA: `risk-heuristic.ts` (rbac/tenant/payment/stock/notif + zones) | TS-only, PHP belum |
| Context pack | "perlu" | ADA: `context-pack.ts` `buildContextPack()` (mission+repo+authority+evidence+trimmed) | reuse |
| Diff awareness | "code-observer baru" | SEBAGIAN: `diff-awareness.ts` baca git status/log + risk tag — TAPI di hermesRoot, bukan repo project, no clean/adjust/revisi | extend |
| Feedback types | "perlu" | ADA: `storeFeedback` (challenge/correction/confirmation/reuse/reject) | map ke kategori |
| compose_context | "tidur" | ADA di MCP, `HERMES_ADVISOR_IN_CHAT=false` default | verify/wire |
| Clean/adjust/revisi loop | inti plan | BELUM ADA | build (gap nyata) |
| PHP/Laravel scanner | F4 | BELUM ADA | build (gap besar) |

Kesimpulan revisi 2026-06-11: yang benar-benar perlu DIBANGUN cuma 3 — (a) loop clean/adjustment/revisi,
(b) stage Architecture+Executor di preset, (c) evidence graph adapter via Graphify. Scanner PHP/Laravel tidak dibangun sendiri dulu; dievaluasi lewat Graphify karena sudah mendukung banyak bahasa termasuk PHP/code AST.

### 2b. Hasil verifikasi wiring small-talk (F0, sudah dicek 2026-06-09)

| Pintu | Jalur | Guard small-talk | Status |
|---|---|---|---|
| Dashboard `/api/ask`, `/v1/chat` | -> `answerWithHermesV2` -> `orchestrator.ts:490` | ADA | AMAN (0 LLM untuk sapaan) |
| Telegram TS legacy | `telegram-assistant.ts:461` -> orchestrator | ADA | aman (tapi legacy, dipensiun) |
| Nous via MCP | `synthesize_with_role` -> `HERMES_LLM.chat()` (mcp:472) | TIDAK ADA | GAP — cuma dilindungi SKILL.md |

Temuan: pintu Dashboard sudah benar. Pintu Nous (yang dipakai PM via Telegram gateway)
BELUM punya guard deterministik di kode MCP — hanya instruksi SKILL.md. Kalau Nous
"lupa" aturan, sapaan tembus ke LLM (cocok dengan gejala token kebakar di log).
Perbaikan F0 = tambah guard `isSmallTalk()` di `synthesize_with_role`/`compose_context`
(reuse modul, ~1 import + 1 if). Detail di `HERMES_F0_TRIAGE_GATE_PLAN.md`.

---

## 3. Prinsip (dari diskusi PM, status CANDIDATE)

1. Nous <-> Hermes berpasangan di tiap titik keputusan.
   - Nous (LLM) = bahasa, maksud, nuansa.
   - Hermes (deterministik) = struktur, boundary, domain, risk, evidence.
   - Hermes TIDAK jalan sendiri di titik yang butuh memahami bahasa.
2. Hermes/Nous TIDAK ngoding. Output = briefing matang. Eksekusi = LLM besar.
3. PM = authority/final gate. BUKAN role pipeline.
4. Role pipeline: Architecture -> Planner -> Executor/Programmer -> Audit -> Reviewer.
5. Bahan bakar irit. LLM besar = api (last resort). Sapaan/meta = 0 LLM. Tool call = murah.
6. Semua hasil bernilai: clean / adjustment / revisi = evidence, bukan sampah.
   Revisi berulang = evidence tinggi.
7. Lihat perilaku & source code, bukan hanya kosa kata (manusia bisa typo).
8. Mandiri, bukan manual: Hermes input evidence sendiri via trigger, bukan disuruh terus.

---

## 4. Roadmap fase (urutan: F0 -> F1 -> F3 -> F2 -> F5 -> F4)

Setiap fase punya GERBANG: tidak lanjut sebelum acceptance fase sebelumnya lulus.

| Fase | Nama | Status | Sifat kerja | Plan detail |
|---|---|---|---|---|
| F0 | Triage Gate | READY | verify wiring small-talk (bukan bikin baru) | `HERMES_F0_TRIAGE_GATE_PLAN.md` |
| F1 | Project Bootstrap (`project_brief`) | READY | build tool tipis di atas yang ada | (nanti) |
| F3 | Discussion Capture (auto candidate) | READY (revisi UX) | auto-detect + low tier + promote bergate | (nanti) |
| F2 | Auto-Retrieval (`metadata_search`) | BLOCKED | butuh keputusan backend search | (nanti) |
| F5 | Efficiency Pass | BLOCKED | butuh baseline + F0-F3 stabil | (nanti) |
| F4 | Multi-Project + Evidence Graph (Graphify) | READY_FOR_DISCOVERY | Graphify sidecar dulu, PHP scanner custom ditunda | `HERMES_GRAPHIFY_INTEGRATION_PLAN.md` |

Catatan koreksi vs audit:
- F0 BUKAN tulis regex baru di SKILL.md. F0 = verifikasi `small-talk.ts` benar
  ter-wire ke jalur Telegram/Nous & benar mem-bypass LLM. Kalau sudah, F0 = dokumentasi
  + test. Kalau belum, baru wiring.
- F3 BUKAN manual-only. Auto-detect kandidat keputusan -> simpan Tier 1 (`llm_general`)
  status candidate -> promote hanya via evidence lanjutan / source behavior / PM gate.
- Composer TIDAK dilempar Phase 5. Core sudah ada; verify/wire menyusul setelah F1.

---

## 5. Yang perlu DIBANGUN (gap nyata, bukan verify)

1. Graphify sidecar adapter untuk F4: import project by path, build/query `graphify-out/graph.json`, dan jadikan Graphify evidence source sebelum custom scanner PHP/Laravel dibuat.

Selesai 2026-07-03:
- Loop clean/adjustment/revisi: `diff-awareness.ts` classifies and maps feedback payload.
- Stage Architecture + Executor: `config/pipeline-presets.json` overlay wires high/critical pipelines; executor remains PM-gated by `advisor-loop.ts`.

---

## 5b. Graphify sebagai evidence engine (revisi 2026-06-11)

Graphify masuk sebagai sub-engine di bawah Hermes, bukan layer decision baru.

```txt
User → Nous → Hermes v2 → Graphify → Hermes v2 → Nous/LLM → User
```

Pembagian final:

| Layer | Tugas |
|---|---|
| Nous | paham bahasa, maksud, ambiguity, jawaban natural |
| Hermes v2 | governance, routing, PM gate, project/session, audit |
| Graphify | evidence graph, code map, relation query, callflow |

Routing baru:

```txt
project question + graphify-out/graph.json exists
  → Hermes query Graphify dulu
  → hasil Graphify jadi evidence
  → Hermes tetap apply policy/reconcile
  → Nous/LLM hanya susun jawaban/briefing
```

Konsekuensi:

- PHP/Laravel scanner custom ditunda sampai Graphify pilot selesai.
- Import project target pindah dari metadata-only menuju Graphify-backed import.
- Graphify output tidak menjadi canonical business truth; tetap evidence tier.
- Detail implementasi ada di `HERMES_GRAPHIFY_INTEGRATION_PLAN.md`.

---

## 5c. Gap status setelah Graphify

| Gap lama | Status baru | Alasan | Acceptance agar dianggap achieved |
|---|---|---|---|
| Scanner PHP/Laravel custom | SUPERSEDED_BY_GRAPHIFY_PILOT | Graphify sudah punya parser/code AST multi-bahasa termasuk PHP dan bisa baca composer/artisan/routes via graph | Graphify berhasil build graph untuk 1 project PHP/Laravel dan query flow dasar |
| Import project metadata-only | REPLACED_TARGET | Target import berubah ke folder/path + graph build; metadata-only jadi fallback | Dashboard import by path berhasil tanpa manual Topics JSON |
| Code map / relation antar file | SUPERSEDED_BY_GRAPHIFY_PILOT | Graphify menghasilkan `graph.json`, `GRAPH_REPORT.md`, `graph.html`, query/path/explain | Hermes bisa query `graphify-out/graph.json` dari chat |
| Architecture/callflow extraction | SUPERSEDED_BY_GRAPHIFY_PILOT | Graphify punya `graphify export callflow-html` | Callflow HTML muncul untuk project pilot |
| Auto-retrieval evidence source | PARTIAL_REPLACEMENT | Graphify bisa jadi evidence source, tapi Hermes routing belum wire | `project question + graph exists` route query Graphify sebelum RAG/search |
| Clean/adjustment/revisi loop | ACHIEVED 2026-07-03 | Graphify tidak klasifikasi hasil diff; Hermes `diff-awareness.ts` sekarang yang klasifikasi dan map feedback payload | Optional auto-store hook later |
| Stage Architecture + Executor preset | ACHIEVED_BY_CONFIG 2026-07-03 | Graphify bukan role pipeline; overlay `config/pipeline-presets.json` sudah menambah `architect` + `executor` untuk high/critical | No action; executor remains PM-gated |
| PM gate / governance / blocked action | NOT_REPLACED | Tetap Hermes domain | Semua Graphify answer tetap lewat Hermes policy/reconcile |
| n8n live smoke PASS/DISCUSS/PM_REVIEW/BLOCKED | STILL_OPEN | Graphify tidak mengganti smoke n8n | Live n8n runtime branch test selesai |

Rule achieve:

```txt
SUPERSEDED_BY_GRAPHIFY_PILOT ≠ DONE.
Boleh di-achieve hanya setelah pilot Graphify lulus acceptance.
```

Praktisnya:

1. Jika Graphify pilot sukses, gap scanner PHP/Laravel + code map + callflow bisa ditutup sebagai `ACHIEVED_BY_GRAPHIFY`.
2. Jika Hermes sudah wire query Graphify di chat, gap auto-retrieval bisa naik dari `PARTIAL_REPLACEMENT` ke `ACHIEVED_BY_GRAPHIFY`.
3. Clean/adjust/revisi loop dan Architecture+Executor preset sudah ditutup di Hermes; Graphify tidak mengganti fungsi itu.

---

## 6. Guardrails (locked, tidak berubah)

- Hermes = governance, Nous = runtime, MCP = bridge.
- P-003 autonomous BLOCKED (`HERMES_AUTONOMOUS_ENABLED=false`).
- Phase 4 runtime NOT_ENABLED (`HERMES_RUNTIME_ENABLED=false`).
- Telegram tidak bisa import project.
- Trust tier: canonical > curated > metadata_index > llm_general.
- Auto-capture max tier = `llm_general` (Tier 1). Promote butuh PM gate.
- PM = final gate untuk semua WRITE.

---

## 7. Sumber & referensi

- Diskusi mentah: `../../HERMES_NOUS_V2_MONITORING_2026-06-09.md` (root JS-Project)
- Flow draft: `../../HERMES_NOUS_CYCLE_FLOW_PLAN_2026-06-09.md` (root JS-Project)
- Audit agent lain: `../../audit_architecture/` (root JS-Project)
- Source diuji: current paths under `architecture/src/lib/{persistence/advisor-loop,tools/task-router,context/context-pack,context/context-builder,analysis/risk-heuristic,reporting/diff-awareness,conversation/small-talk,conversation/memory}.ts`

---

## 8. Changelog

| Date | Author | Change |
|---|---|---|
| 2026-06-09 | opencode | Buat master plan: kombinasi diskusi PM + audit agent lain. Verdict ACCEPT/REVISE/REJECT atas audit. Tabel hasil uji source (mayoritas sudah ada). Roadmap F0-F4 dengan koreksi. Status DRAFT/NEEDS_PM_REVIEW, belum LOCKED. |
| 2026-06-09 | opencode | Tambah Section 2b: hasil verifikasi wiring small-talk. Dashboard AMAN (guard di orchestrator:490). Nous/MCP GAP (synthesize_with_role tanpa guard, cuma SKILL.md). F0 jadi konkret: patch kecil guard di MCP. |
| 2026-06-11 | opencode | Revisi aktif untuk Graphify: F4 menjadi Multi-Project + Evidence Graph; scanner PHP/Laravel custom ditunda; Graphify ditempatkan sebagai evidence engine di bawah Hermes, bukan decision layer. |
| 2026-06-11 | opencode | Tambah gap status matrix: gap yang tergantikan Graphify diberi status SUPERSEDED_BY_GRAPHIFY_PILOT/PARTIAL_REPLACEMENT; clean-adjust-revisi dan Architecture+Executor tetap STILL_OPEN. |