# HANDOFF â€” Hermes v2 Composer + Tier + Self-Awareness + Security

**Date:** 2026-06-07
**Branch:** main
**HEAD:** a9b1e30
**Status:** MERGED_TO_MAIN | analysis_with_policy (runtime ENABLED) | autonomous OFF
**Tests:** 221/221 PASS | typecheck clean

---

## 1. Ringkasan Sesi

Sesi ini mengubah Hermes dari "asisten analisis read-only" menjadi **conductor sadar-diri** dengan tier LLM, mission boundary, persona PM, dan security hardening â€” semua tetap di bawah PM gate.

Tema besar yang diselesaikan:

1. Stabilisasi output + classifier (small-talk, intent null-safe, anti-echo).
2. Postgre memory aktif (migration, smartpos topic, reuse cepat).
3. Analytics + dashboard (coverage/confidence/source/risk/reuse).
4. Metadata-driven loader (governance/conflict/allowlist/domain) + raw sample inject (authority-filtered, secret-guarded).
5. Self-awareness A9-A12 (persona, rationale, contextual restraint, quiet assistant).
6. Composer runtime v0 (mission classifier + context pack + advisor loop + A8 dry-run handoff).
7. LLM tier restructuring (light_simple/light_rag/planner/architect, escalation chain, metrics).
8. Security hardening M1-M10 (escalation validation, secret redaction, prompt-injection sanitize, rate limit, budget enforcement).

---

## 2. Posture (WAJIB dibaca)

```txt
HERMES_RUNTIME_ENABLED=true   -> mode analysis_with_policy (aksi dievaluasi policy matrix)
HERMES_AUTONOMOUS_ENABLED=false -> tidak ada eksekusi otonom (P-003)
writeAccess=false             -> tidak ada perubahan project code (A8 executor wiring ABSENT by design)
PM = gate akhir untuk semua write
raw 1k full RAG: BLOCKED. Hanya batch_1 authority-filtered + raw_sample (tier 2).
C-016 / SmartPOS execution: BLOCKED tanpa PM activation eksplisit (HERMES_MISSION_BOUNDARY).
9router localhost:20128 JANGAN di-kill saat smoke test.
```

A8 `executionReadiness().ready` SELALU false karena executor wiring sengaja tidak ada. Melepas dry-run butuh: wiring executor + `HERMES_AUTONOMOUS_ENABLED=true` + keputusan PM terkontrol.

---

## 3. Modul Baru (lib/)

| File | Fungsi |
|------|--------|
| `small-talk.ts` | deteksi greeting fuzzy (shared) |
| `runtime-state.ts` | sumber kebenaran flag runtime (DEC-007) |
| `mission-classifier.ts` | kategori + verdict + responsePosture (A10) + HERMES_MISSION_BOUNDARY |
| `context-pack.ts` | A4 context pack: evidence + diff + authority + persona + security |
| `diff-awareness.ts` | A5 git read-only + risk tag |
| `advisor-loop.ts` | A6 pipeline + timeout + circuit breaker + route escalation |
| `handoff.ts` | A8 dry-run proposal + validator + executionReadiness |
| `task-router.ts` | tier routing (memory/simple/light_rag/medium/high/execution) |
| `llm-metrics.ts` | S5 metrics in-memory + summary |
| `pm-persona.ts` | A9 persona dari FINAL_DECISIONS/PM_DECISION_QUEUE/TASK_LEDGER + A11 rationale |
| `quiet-assistant.ts` | A12 jawaban ringkas untuk keputusan tercatat |
| `decision-rationale.ts` | A11 store + versioning rationale |
| `redaction.ts` | M2 secret redact + M4 prompt-injection sanitize |

---

## 4. Endpoint Baru (hermes-v2-server.ts)

```txt
POST /api/compose      mission classifier + context pack + (opsional) advisor. Rate limit 20/min/IP.
POST /api/handoff      A8 dry-run proposal + validator + executionReadiness. Rate limit 20/min/IP.
GET  /api/llm-metrics   S5 metrics summary.
GET  /api/analytics     coverage/confidence/source/risk/reuse (sudah ada, diperluas).
GET  /dashboard         chart UI (token via localStorage).
```

Semua token-protected, body+message size limit, prompt-injection disanitasi di /api/ask + /v1/chat.

---

## 5. Commits Sesi Ini (urut)

```txt
870786b composer runtime v0 #1: mission classifier
9705a29 composer runtime v0 #2: context pack + diff awareness
3c2906a composer runtime v0 #3: advisor loop + circuit breaker
78041c1 A10: contextual restraint (responsePosture)
8b24912 DEC-007: runtime flag from env
de6f4ef A9+A11: PM persona + decision rationale
a488fc5 A12: quiet assistant + checkpoint
0f760ad wire A10 posture, A12 quiet+threshold, expand A9, A11 rationale store, finish DEC-007
c2c72ba #1 /api/compose endpoint
30f1618 #2 raw sample inject
cab8392 checkpoint composer wiring + raw sample
2704cca A8 dry-run handoff
84b4418 tier restructure (S1+S2+S4+S5+S6) + task-router + advisor escalation
98d7265 checkpoint A8 + tier
3ba9c66 attach task-router to orchestrator result
a9b1e30 security hardening M1-M10
```

## 6. Memory State (live)

```txt
active knowledge: ~78+ (metadata_index 46, curated/usable, llm_general, needs_review, raw_sample)
coverage topic: governance, conflict, allowlist, authority, rbac, stock, payment, laundry,
                restaurant, sidebar, multi_tenant, owner_package, notification, smartpos, history
reuse: naik (domain queries hit memory)
```

## 7. npm scripts berguna

```txt
npm run hermes:v2:server        start server (port 8731)
npm run hermes:v2:migrate       buat tabel assistant_knowledge/feedback
npm run metadata:load           inject metadata mapping (read-only, aman)
npm run raw:sample:inject -- --domain=rbac --limit=3 --commit   inject sample konten authority-filtered
npm run decision:rationale:sync [--commit]   sync rationale store + versioning
npm test                        211 lib tests via tsx --test
npm run typecheck               tsc --noEmit
```

## 8. Yang Belum / Opsional (untuk sesi berikut)

```txt
- /compose command di Telegram (tinggal panggil /api/compose dari handler bot)
- Sample raw inject domain lain (payment, stock) — authority-filtered
- A9 patterns dinamis (sekarang 7 regex heuristik; bisa di-extract per-keputusan)
- A8 lift dari dry-run: butuh executor wiring + HERMES_AUTONOMOUS_ENABLED=true + PM gate terkontrol
- LLM tier: monitor /api/llm-metrics untuk lihat distribusi model nyata setelah dipakai harian
```

## 9. Cara Verifikasi Cepat

```txt
1. npm run typecheck            -> harus PASS
2. npm test                     -> 221/221 PASS
3. npm run hermes:v2:server     -> /api/health lapor runtime ENABLED, autonomous false, writeAccess false
4. POST /api/compose {"input":"kerjakan C-016"} -> verdict BLOCKED, posture ask_decision (anti-drift)
5. POST /api/compose {"input":"cek RBAC cashier role"} -> ALLOW_READ_ONLY, route light_rag/simple
```

## 10. Catatan Operasional

```txt
- config/hermes-llm.json di-gitignore. Perubahan tier ada di mesin lokal + .bak backup;
  logic punya DEFAULT_ESCALATION fallback di lib/llm.ts kalau config tidak ada/invalid.
- Saat smoke test: matikan server via taskkill /PID <id> /T /F. JANGAN Get-Process node | Stop-Process
  (bisa kena 9router 20128).
- HERMES_COMMAND_AUDIT.md adalah runtime log; jangan ikut di-commit.
```

---

*Handoff selesai. Hermes v2 sekarang conductor sadar-diri dengan tier LLM, mission boundary,
persona PM, dan security berlapis — tetap PM sebagai gate akhir. Terima kasih atas arahannya. ^^*
