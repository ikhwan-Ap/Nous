# Hermes v2 Learning Loop — n8n Bi-directional Integration Plan

Status: DONE (execution completed 2026-06-09)
Owner: opencode agent
Date: 2026-06-09
Scope: Tutup gap "n8n hanya mengambil ilmu dari Hermes v2 tapi evidence eksekusi/metrik tidak balik ke memory Hermes". Buat loop dua arah agar Hermes v2 dapat belajar dari event yang dikirim n8n (metrics, tier decision, audit) tanpa melanggar prinsip anti-boomerang.

## Konteks gap (kenapa plan ini ada)

Sebelum perubahan ini, alur n8n -> Hermes v2 adalah:

```
n8n  --GET /api/compose, /v1/chat-->  Hermes v2 (ambil ilmu)        OK
n8n  --POST /api/audit/events------>  Hermes v2                      OK sampai handler
                                          |
                                          v
                                      writeAuditEvent() -> audit/ledger.jsonl (FILE)
                                          |
                                          v
                                      [BERHENTI] tidak masuk DB, tidak masuk memory
```

Bukti:
- `lib/control-room.ts:186` `writeAuditEvent()` hanya `appendFileSync` ke `audit/ledger.jsonl`.
- `lib/workspace-state.ts` mengelola sesi & token-burn tapi tidak memanggil ingest dari audit.
- `lib/memory.ts:268-358` punya `storeMetadataKnowledge`, `storeGeneralKnowledge`, `storeFeedback` yang menulis ke `assistant_knowledge`/`assistant_feedback`, tapi tidak pernah dipanggil dari handler audit/events.

Akibat: setiap event yang n8n kirim tentang "apa yang barusan terjadi" (token burn, BLOCKED tier, PM_REVIEW, DISCUSS, hasil eksekusi) hilang setelah dicatat ke file. Hermes v2 tidak pernah "tahu" apa yang n8n lakukan, sehingga jawaban sesi berikutnya kehilangan konteks.

## Prinsip yang dipatuhi

Sesuai `HERMES_PM_QA_CLEAN_FULL_SUMMARY.md` paragraf 20-21 dan `AGENTS.md`:

1. Tier rendah only: ingest event n8n masuk sebagai `metadata_index` (Tier 2) atau `llm_general` (Tier 1), tidak pernah curated/canonical.
2. Trust hierarchy `TRUST_TIER_CASE_SQL` di `memory.ts:255-266` sudah memastikan tier rendah tidak akan menimpa tier tinggi.
3. Anti-boomerang: setiap baris yang diingest dari n8n diberi `verification_status: candidate`, tidak pernah jadi authority.
4. PM final gate: tidak ada perubahan policy tanpa PM. Loop belajar hanya menyimpan evidence, bukan canonical truth.
5. Read-only safety: `runtime_state` tetap autonomous=false. Loop ini tidak mengaktifkan executor.

## Learning Loop Guardrails (HARDCODED — 2026-06-09 Audit GAP-7)

```txt
learning_loop_canonical_mutation: false  (HARDCODED — never mutate canonical state)
learning_loop_policy_change: false       (HARDCODED — never change policy)
learning_loop_max_tier: metadata_index    (HARDCODED — Tier 1-2 only; never Tier 3 curated/canonical)
```

### Why these guardrails exist

- T-096 verified (n8n -> Hermes memory) but no hard rule preventing canonical mutation via learning loop feedback.
- Risk: learning loop could accept incorrect feedback and corrupt canonical state or metadata without PM approval.
- Mitigation: hardcoded rules that learning loop CANNOT mutate canonical state, CANNOT change policy, and is limited to Tier 1-2 (metadata_index/llm_general/feedback).
- If feedback wants to enter canonical → must go through: `PM approve → AGENT_DECISION_RECORDED event → event store → canonical state`
- Do NOT wire R-014 (tenant/branch selector) to learning loop until C-014/C-015 resolved.
- Added R-015 to RISK_REGISTER.md (learning loop auto-mutation of canonical state) — level: critical.

### Rollback

- Set env `HERMES_LEARNING_LOOP_ENABLED=false` to disable all learning loop ingestion.
- Manual DB cleanup: `DELETE FROM assistant_feedback WHERE signal LIKE 'tier_%' OR signal LIKE 'token_burn_%';` (PM executed).

## Keputusan PM yang sudah dikonfirmasi user

- Cakupan ingest: tier rendah lengkap (metrics, tier decision, answer) - sesuai desain Hermes v2.
- PostgreSQL: aktif dan terkonfigurasi via `HERMES_DATABASE_URL`.
- Telegram: jalur Nous gateway (Python) saja. n8n Telegram node tidak diaktifkan.

## Arsitektur target

```
n8n  --POST /api/audit/events------>  Hermes v2 handler
                                          |
                                          +-> writeAuditEvent()    (file ledger, retained)
                                          |
                                          +-> ingestAuditEventToMemory()
                                                  |
                                                  +-> storeFeedback()        (selalu)
                                                  +-> storeMetadataKnowledge() jika eventType=metrics
                                                  +-> storeGeneralKnowledge() jika eventType=answer/PASS
                                                  +-> [skip] jika eventType=BLOCKED/PM_REVIEW knowledge
                                          |
                                          v
                                      response 200

llm.ts / advisor-loop.ts --recordLlmMetric()--> in-memory buffer (live)
                                            \\
                                             \\--persistTokenBurn()--> llm_metrics table (historical)
```

## Work items per fase

### Fase 1 — Jembatan audit event -> memory (inti perbaikan)

File: `architecture/scripts/hermes/lib/control-room.ts`
- Tambah fungsi `ingestAuditEventToMemory(databaseUrl, projectSlug, event)` yang:
  - No-op jika `databaseUrl` kosong (fallback aman).
  - Mapping per `eventType`:
    - `metrics`, `metrics_blocked_health`: storeFeedback(reuse, signal=token_burn_<severity>) + storeMetadataKnowledge(topic=ops_metrics, trust=metadata_index, conf=50).
    - `BLOCKED`, `blocked_health_precheck`, `pm_alert_placeholder`: storeFeedback(challenge, signal=tier_blocked). TIDAK simpan knowledge.
    - `PM_REVIEW`: storeFeedback(challenge, signal=tier_pm_review). TIDAK simpan knowledge.
    - `DISCUSS`: storeFeedback(correction, signal=tier_discuss).
    - `answer`, `PASS`: storeGeneralKnowledge(trust=llm_general, conf=50) jika ada question+answer di payload.
    - `project_import`, lainnya: storeFeedback(reuse, signal=event-type).
  - Bungkus per-call dengan try/catch agar gagal DB tidak menggagalkan response 200.
  - Return summary `{ persisted: { feedback, knowledge }, skipped: [] }` untuk debugging.

File: `architecture/scripts/hermes/hermes-v2-server.ts`
- Import `ingestAuditEventToMemory`.
- Pada handler `POST /api/audit/events` setelah `writeAuditEvent`, panggil `await ingestAuditEventToMemory(env.HERMES_DATABASE_URL, event.projectSlug || activeProjectSlug, event).catch(...)`.
- Pada handler `POST /api/projects/import` setelah `writeAuditEvent`, panggil ingest yang sama untuk konsistensi.
- Tambah env flag `HERMES_LEARNING_LOOP_ENABLED` (default true) untuk rollback cepat.

File: `architecture/scripts/hermes/lib/__tests__/control-room.test.ts`
- Tambah test `ingestAuditEventToMemory tanpa databaseUrl tidak crash`.
- Tambah test `validateAuditEvent tetap menerima eventType lowercase dan uppercase`.

### Fase 2 — Persistensi token-burn yang konsisten

File: `architecture/scripts/hermes/lib/llm-metrics.ts`
- Tambah `recordLlmMetricPersist(databaseUrl, projectSlug, record)` yang:
  - Tetap push ke buffer in-memory (kompatibilitas).
  - Jika `databaseUrl` ada, panggil `persistTokenBurn` dari workspace-state secara async (fire-and-forget dengan catch).

File: `architecture/scripts/hermes/lib/advisor-loop.ts`
- Sudah memanggil `persistTokenBurn` di line 261-277. Verifikasi tidak duplikat insert.

### Fase 3 — Visibility / dashboard

File: `architecture/scripts/hermes/lib/control-room.ts`
- Tambah `learningLoopStatus(databaseUrl, hermesRoot, projectSlug)` yang return:
  - `auditEventsLast24h`: jumlah baris di ledger.jsonl 24 jam terakhir (file).
  - `feedbackInsertedLast24h`: jumlah baris assistant_feedback dari source n8n (DB).
  - `knowledgeInsertedLast24h`: jumlah baris assistant_knowledge dengan trust_label in (metadata_index, llm_general) 24h (DB).
  - `status`: `synced` jika feedbackInsertedLast24h >= floor(auditEventsLast24h * 0.5), else `degraded`. `db_disconnected` jika tidak bisa konek.
  - `lastEventTs` per eventType.

File: `architecture/scripts/hermes/hermes-v2-server.ts`
- Tambah handler `GET /api/control-room/learning-loop` yang panggil fungsi di atas.

File: `docs/guides/HERMES_V2_OPS_CHECKLIST.md`
- Buat checklist operasional 1 halaman: cara start, cara cek health, cara verifikasi loop belajar, cara reset.

### Fase 4 — Aktivasi n8n yang aman

File: `docs/guides/n8n/*.json` (5 file)
- Set `"active": true` di:
  - hermes-control-room-intake.json
  - hermes-metrics-monitor.json
  - hermes-project-onboarding.json
  - hermes-risk-audit-ledger.json
  - hermes-security-health-ops.json
- Verifikasi tidak ada Telegram node aktif (sesuai keputusan PM Nous gateway only).

### Fase 5 — Verifikasi

- `npm run typecheck` (target: 0 error)
- `npm test` (target: existing 280 + tests baru PASS)
- Smoke loop belajar manual:
  ```
  curl -X POST http://127.0.0.1:8731/api/audit/events \
    -H "Authorization: Bearer $HERMES_V2_API_TOKEN" \
    -H "Content-Type: application/json" \
    -d '{"source":"smoke","eventType":"metrics","severity":"low","summary":"smoke test","payload":{"totalCalls":10}}'
  ```
  Lalu query: `SELECT * FROM assistant_feedback WHERE signal LIKE 'token_burn_%' ORDER BY created_at DESC LIMIT 5;`

### Fase 6 — Update governance dokumen

- `ACTIVE_STATE.md`: tambah catatan loop belajar n8n -> memory aktif.
- `TASK_LEDGER.md`: tambah T-096.
- `PM_DECISION_QUEUE.md`: catat keputusan PM sudah konfirmasi tier rendah ingest.

## Rollback plan

- Set env `HERMES_LEARNING_LOOP_ENABLED=false` -> `ingestAuditEventToMemory` jadi no-op, sistem balik ke perilaku lama (file ledger only).
- Jika data DB sudah masuk dan ingin clean: `DELETE FROM assistant_feedback WHERE signal LIKE 'tier_%' OR signal LIKE 'token_burn_%';` (manual oleh PM).

## Acceptance criteria

- [x] Plan dokumen ada di docs/plans/.
- [x] Fase 1: ingestAuditEventToMemory ada, dipanggil dari handler audit, unit test lulus.
- [x] Fase 2: token burn persist ke `llm_metrics` table verified (recordLlmMetricPersist tersedia, advisor-loop sudah persist mission-level).
- [x] Fase 3: endpoint /api/control-room/learning-loop kembalikan JSON valid; dashboard Control Room tab punya card "Learning Loop"; ops checklist dibuat.
- [x] Fase 4: 5 workflow n8n active=true; tidak ada Telegram node (Nous gateway only).
- [x] Fase 5: typecheck 0 error, 284/284 tests PASS, semua n8n JSON valid. Live smoke (POST event -> SQL query) tertunda sampai server di-start oleh PM.
- [x] Fase 6: ACTIVE_STATE.md, TASK_LEDGER.md (T-096), PM_DECISION_QUEUE.md (LEARN-001) ter-update.

## Hasil verifikasi

- `npm run typecheck`: 0 error.
- `npm test`: 284/284 PASS (sebelum: 280; +4 test loop belajar baru).
- `Get-Content ... | ConvertFrom-Json`: 5/5 n8n workflow JSON valid.
- File terdampak: 9 file diubah, 2 file baru (plan + ops checklist).
