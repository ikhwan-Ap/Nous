# HANDOFF — 2026-06-06 (sesi sore) — Hermes Controller Split + RAG UX

## 1. Konteks Penting

```txt
FOKUS: build Hermes framework (BUKAN menyelesaikan SmartPOS C-013/C-014/C-015/C-016).
Phase 3 COMPLETE, Phase 4 Policy APPROVED_WITH_CONDITIONS, Phase 4 Runtime NOT_ENABLED.
P-002 Raw RAG ACTIVE (108 files, authority filter). P-003 autonomous BLOCKED.
```

Mission boundary: lihat `HERMES_MISSION_BOUNDARY.md`. C-013/C-014/C-015 CLOSED sebagai evidence. C-016 backlog SmartPOS, BLOCKED sampai PM aktivasi.

## 2. Yang Dikerjakan Sesi Ini

### Cleanup audit lanjutan
- Hapus dead `architecture/scripts/hermes/telegram-bot.stub.ts` (telegraf sudah dihapus sebelumnya).
- `package.json`: buang script `telegram:legacy*`, rapikan daftar `typecheck`.
- `phase2-sql-dry-run.ts` di-hardening: `events` & `canonical_states` pakai `project_id NOT NULL REFERENCES projects(id) ON DELETE CASCADE`.
- SQL ROLLBACK nyata dieksekusi (BEGIN..ROLLBACK) → PASS, tanpa ubah data. `phase2:db:validate` PASS.

### Controller split (behavior-preserving)
`telegram-assistant.ts`: ~1,586 → **975 lines**. Modul baru di `architecture/scripts/hermes/lib/`:
| File | Isi |
|---|---|
| `commands.ts` | `CommandHandler`, `CommandResult`, `resolveCommand()` + `commandRegistry` routing |
| `llm.ts` | `createLlmClient()` — provider/model/routing, prompt role, SSE/JSON parse |
| `rag-format.ts` | `formatShortRagAnswer`, `buildPolicyGlossary`, expand policy code |
| `raw-rag.ts` | Raw RAG Batch 1/2 search + topic list |
| `metadata-source.ts` | `topicSources`, metadata DB/file query, `validateSourceGraph` (dependency-injected) |
| `brief-curated.ts` | `briefTopicList`, `compactBrief`, `curatedAnswer`, `validateCurated`, `blockFromBrief` |

### RAG UX
- `/rag <topic>` = ringkasan eksekutif (LLM, format bullet berlabel Kondisi/Bukti/Risiko/Blocker/Next).
- `/rag detail <topic>` = sintesis detail (LLM) + metadata batch.
- `/rag sources <topic>` = evidence only, **TANPA LLM**.
- `LLM_USAGE_POLICY.md` baru: hanya `/rag` (summary+detail) yang call LLM; sisanya deterministic.

## 3. Status Verifikasi

```txt
npm.cmd run typecheck: PASS
npm.cmd run phase2:sql:dry-run: PASS
npm.cmd run phase2:db:validate: PASS (eventCount=5, caught_up, rawContentIngested=false)
assistant:dry -- status / validate all / validate source / validate curated: PASS
assistant:dry -- rag stock / rag detail stock / rag sources stock: PASS
assistant:dry -- curated stock / brief rbac / source stock: PASS
```

## 4. Fakta Teknis

- Hanya `/rag` yang memanggil LLM (`llmClient.chat`). Verifikasi: grep `llmClient.chat` di `telegram-assistant.ts` + `raw-rag.ts`.
- LLM config dibaca dari `config/hermes-llm.json` (gitignored). Model rag default `mimo-v2.5-pro`, fallback ke `9router_cloud`/`9router_local`.
- `HERMES_DATABASE_URL` ada di `hermes/.env` (jangan echo isinya).
- Telegram controller pakai `grammy`. Telegraf SUDAH dihapus — jangan tambah lagi.

## 5. Jangan Diundo
- `lib/*.ts` baru sudah di-import `telegram-assistant.ts`; jangan define ulang fungsi yang sudah dipindah.
- Jangan kembalikan `telegram-bot.stub.ts` / telegraf.
- Jangan revert CASCADE/NOT NULL di schema & phase2 migration.

## 6. Next Step (rekomendasi)

```txt
Lanjut split: fallback intent classifier + actionGate + status/readiness reports keluar dari telegram-assistant.ts.
Target: telegram-assistant.ts < 700 baris, hanya jadi wiring/bot glue.
Setelah itu: Phase 4 runtime harness DALAM dry-run saja (jangan enable runtime).
```

## 7. Do Not Do Yet

```txt
- Jangan enable Phase 4 runtime tanpa PM command eksplisit.
- Jangan autonomous action / auto-fix (P-003).
- Jangan raw-index 1k markdown / import raw MD ke Postgre canonical state.
- Jangan stock cutover (P-009).
- Jangan mulai C-016 atau ubah RBAC/payment/tenant code tanpa PM approval.
```

## 8. Entry Point Sesi Berikutnya

```txt
Baca: HERMES_PROGRESS_MAP.md (section 4 = status split, section 6 = build path),
      ACTIVE_STATE.md, HERMES_MISSION_BOUNDARY.md, LLM_USAGE_POLICY.md.
Kondisi: controller split berjalan (975 baris), RAG 3 mode aktif, semua typecheck/smoke PASS.
```
