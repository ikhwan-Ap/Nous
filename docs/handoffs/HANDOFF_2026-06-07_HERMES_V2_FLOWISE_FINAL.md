# HANDOFF — 2026-06-07 — Hermes v2 Runtime Assistant + Flowise (FINAL, istirahat)

## Status

```txt
Mode: analysis-only runtime assistant. Runtime EXECUTION still NOT_ENABLED.
P-003 autonomous/auto-fix: BLOCKED. Stock cutover (P-009): BLOCKED.
PM = final decision gate. Hermes & agents propose; PM decides.
Hermes is project-agnostic (project = HERMES_PROJECT_SLUG, default my-monorepo).
```

## Yang dikerjakan sesi ini

### Hermes v2 assistant loop
`parse -> small-talk guard -> memory recall -> search -> LLM role loop (max 3) -> critic -> learn`
- File: `lib/orchestrator.ts`, `lib/search.ts`, `lib/memory.ts`, `lib/critic.ts`
- Small talk ("halo", "hi", "test") short-circuit, tidak masuk pipeline.
- Output default ringkas: model ditampilkan, evidence diringkas (trust count), critic/loop disembunyikan kecuali `detail`.

### LLM role rotation (FIX: dulu selalu mimo-v2.5-pro)
- `pickRoleForIteration()` di `lib/orchestrator.ts` pilih role per intent+iterasi:
  review/task -> planner->audit->reviewer; challenge -> reviewer->audit; answer -> audit->reviewer.
- Model diganti ke **Hermes-Fast** + token output diturunkan (50000 -> 1500) untuk kecepatan.
- Config: `config/hermes-llm.json` (backup di `config/hermes-llm.json.bak`).

### Memory (Postgre, shared semua channel)
- Tabel: `assistant_knowledge`, `assistant_feedback` (migrate: `npm run hermes:v2:migrate`).
- Hardening: normalized fingerprint (buang stopword/filler), fuzzy recall (keyword overlap per topik), TTL 30 hari, filter confidence<50 + garbage topic, prune (`npm run hermes:v2:memory -- --prune`).
- Inspector: `/memory` (Telegram), `npm run hermes:v2:memory`, `npm run hermes:v2:sql -- "<SELECT...>"` (read-only, write butuh HERMES_V2_SQL_ALLOW_WRITE=true).

### Channels (semua share 1 memory)
- Telegram: `/ask`, `/ask ringkas`, `/ask detail`, `/memory`, `/policy*`, `/coverage`, `/flow`, `/flowise`.
- HTTP server (`npm run hermes:v2:server`, default 127.0.0.1:8731):
  `/api/ask`, `/api/memory`, `/api/flow` (GET list + POST run), `/v1/models`, `/v1/chat/completions` (stream chunked).
  Guard: `HERMES_V2_API_TOKEN` (Bearer) + rate limit per menit.
- Flowise: `/flow <flowId> <pertanyaan>` dan `POST /api/flow` -> hasil disimpan ke memory yang sama (trust_label `flowise`).

### Output & routing fixes
- LLM prompt: project-agnostic + PM-as-final-gate (tidak hardcode SmartPOS).
- `/brief` regex diketatkan (tidak nyangkut kata "flow").
- `actionGate` diketatkan: butuh action verb + permission marker (tidak fire untuk pernyataan/peran). `pos` alias `\bpos\b` (tidak match "smartpos").
- Project slug fully parameterized (telegram-assistant, reports, metadata-source, search, orchestrator, server).

## Verifikasi

```txt
npm run typecheck: PASS
npm test: PASS (39 tests)
npm run assistant:dry -- "halo": small-talk (no pipeline)
npm run assistant:dry -- "ask ringkas review laundry": fast, role=reviewer, model=Xiaomi via 9router_local
npm run hermes:v2:memory: live DB OK
DB live: assistant_knowledge active = rbac/stock/laundry; garbage 'jadi_saat_kita' rejected
```

## Cara pakai (besok)

```bash
npm run hermes:v2:server     # backend + API + /v1
npm run assistant            # Telegram bot live (token sudah di .env)
npm run flowise              # Flowise di :6000 (opsional)
npm run hermes:v2:memory     # cek data masuk
```

UI eksternal (semua lokal): connect ke `http://localhost:8731/v1`, model `hermes-v2`, key `hermes-local` (atau HERMES_V2_API_TOKEN).

## Catatan penting

```txt
- config/hermes-llm.json diubah ke Hermes-Fast. Kalau mau balik ke mimo-v2.5-pro untuk kualitas lebih dalam (tapi lambat), restore dari config/hermes-llm.json.bak.
- mimo-v2.5-pro dengan maxOutputTokens 50000 = penyebab lambat/timeout sebelumnya.
- docker-compose.langflow.yml + docker-compose.nextchat.yml ada untuk UI lokal (belum dipakai).
- Flowise integration milik PM, sudah masuk typecheck + ter-bridge ke memory.
```

## Do Not (tetap)

```txt
- Jangan enable Phase 4 runtime execution.
- Jangan autonomous auto-fix.
- Jangan stock cutover / production deploy.
- Jangan mulai C-016 tanpa aktivasi PM eksplisit.
```

## Commits sesi ini (origin/main)

```txt
fe1d6f5 hermes:v2:sql read-only db inspector
ea948e1 memory hardening + PM prompt + actionGate/brief routing + smalltalk
8ddbdfc flowise bridge to hermes memory + typecheck
<commit berikut> /api/flow + LLM role rotation + Hermes-Fast model + docs/handoff
```
