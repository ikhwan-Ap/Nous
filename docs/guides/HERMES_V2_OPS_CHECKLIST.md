# Hermes v2 Operational Checklist

Singkat untuk PM. Cetak satu halaman, simpan dekat layar.

## 1. Cara Start (urutan wajib)

```
1) Start-Hermes-v2.bat        -> server :8731 nyala (typecheck + 280+ tests sudah PASS)
2) Start-n8n-Local.bat        -> n8n :5678 nyala, auto-import 5 workflow
3) (opsional) start hermes-runtime/Nous gateway untuk Telegram
```

Verifikasi cepat:
```
curl http://127.0.0.1:8731/api/control-room/health
```
Status `safe: true` dan `runtime.autonomousExecution: false` artinya posture aman.

## 2. Cek tiap pagi (5 menit)

| Apa | URL / SQL | Sehat kalau |
|---|---|---|
| Server alive | http://127.0.0.1:8731/dashboard | Tab "Control Room" bisa load |
| Loop belajar | GET /api/control-room/learning-loop | `status: synced` |
| Token burn | GET /api/metrics/tokens?days=1 | `executorCalls: 0` (P-003) |
| Audit ledger | GET /api/audit/events?limit=20 | tiap eventType muncul |
| n8n alive | http://127.0.0.1:5678 | semua 5 workflow `Active` |

SQL pendek untuk verifikasi loop belajar (24h terakhir):
```sql
SELECT signal, COUNT(*)
FROM assistant_feedback
WHERE created_at > now() - interval '24 hours'
  AND (signal LIKE 'tier_%' OR signal LIKE 'token_burn_%' OR signal LIKE 'event_%')
GROUP BY signal ORDER BY 2 DESC;
```

## 3. Tanda gap mulai bocor lagi

- `learning-loop status: db_disconnected` -> cek `HERMES_DATABASE_URL`.
- `learning-loop status: degraded` -> banyak event audit tidak masuk memory; cek log server di stderr.
- `executorCalls > 0` -> P-003 dilanggar, **stop n8n & Hermes**, panggil PM.
- `feedbackInsertedLast24h` jauh lebih kecil dari `auditEventsLast24h` -> ingest gagal, cek error log.

## 4. Cara reset cepat

| Masalah | Aksi |
|---|---|
| Loop belajar bocor banyak | `HERMES_LEARNING_LOOP_ENABLED=false` di `.env`, restart server. Sistem balik ke perilaku lama (file ledger only). |
| Memory penuh sampah n8n | `DELETE FROM assistant_feedback WHERE signal LIKE 'tier_%' OR signal LIKE 'token_burn_%';` (manual, dengan PM) |
| n8n flood / token burn lonjakan | Matikan workflow `Hermes Control Room v2 - Intake` dulu, biarkan Metrics Monitor saja. |
| MCP `hermes-governance` gagal start | Pastikan cwd MCP wrapper menunjuk ke `D:\App\laragon\www\JS-Project\hermes`, bukan symlink AppData. |

## 5. Yang TIDAK boleh disentuh

- `HERMES_AUTONOMOUS_ENABLED=true` (P-003 BLOCKED).
- Telegram dual-stack (n8n Telegram + Nous gateway dengan token sama). Pilih satu — keputusan PM saat ini: **Nous gateway only**.
- Curated knowledge tier (curated, verified, canonical) dari hasil n8n. Loop belajar hanya boleh ke `metadata_index` / `llm_general` / feedback.
- Raw RAG runtime (Phase 0 masih berlaku).

## 6. Kontak escalation

- Risk gate `BLOCKED` atau `PM_REVIEW` -> PM (Anda) sebagai final gate.
- Bug Hermes v2 server -> rujuk `TASK_LEDGER.md` + `ACTIVE_STATE.md`.
- Bug n8n workflow -> file di `docs/guides/n8n/*.json`, edit JSON-nya bukan UI (UI bisa overwrite).
