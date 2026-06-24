# Hermes v2 Trust Flow

## Kondisi saat ini

Snapshot aktif terakhir:

| Trust label | Jumlah aktif | Makna |
|---|---:|---|
| `llm_general` | 98 | Hasil jawaban LLM / Nous / n8n yang ditangkap sebagai learning rendah. Boleh dipakai sebagai memori perilaku, bukan kebenaran final. |
| `metadata_index` | 47 | Indeks dokumen, event ops, metrics, import, dan pointer evidence. Ini membantu retrieval, tapi bukan keputusan final. |
| `needs_review` | 24 | Kandidat knowledge yang perlu review ulang. Jangan dijadikan source of truth. |
| `curated` | 20 | Ringkasan/domain evidence yang sudah dirapikan. Lebih kuat dari metadata, tapi tetap bukan final kalau belum PM-lock/canonical. |
| `raw_sample` | 4 | Sample mentah untuk pembanding. Evidence rendah. |
| `usable` | 2 | Knowledge usable hasil critic/gate, tapi belum canonical. |
| `canonical` | 0 | PM-locked decision/source-of-truth belum pernah dipromosikan ke `assistant_knowledge`. |
| `code` | 0 | Code-verified fact belum pernah dipromosikan ke `assistant_knowledge`. |

Curated aktif = 20 row: 10 topic x 2 row (`stock`, `rbac`, `multi_tenant`, `laundry`, `payment`, `owner_package`, `restaurant`, `pos`, `sidebar`, `notification`).

## Flow data masuk

```txt
Nous / Dashboard / n8n / Graphify / Import
        |
        v
Hermes v2 API
- /v1/chat/completions
- /api/audit/events
- /api/projects/import
- /api/projects/import-path
        |
        v
Ingest gate
- feedback selalu boleh masuk sebagai jejak/review
- knowledge hanya masuk jika event aman dan punya question+answer
        |
        v
assistant_feedback
- challenge
- correction
- confirmation
- reuse
- reject
        |
        v
assistant_knowledge
- llm_general
- metadata_index
- needs_review
- raw_sample
- curated
- usable
- canonical/code jika nanti ada promotion gate resmi
```

## Trust ladder

```txt
canonical       Tier 6  PM-locked source-of-truth
code            Tier 5  fakta terverifikasi dari repo live / symbol / test evidence
curated         Tier 4  clean summary/domain context yang sudah dirapikan
usable          Tier 4  jawaban hasil critic yang layak dipakai ulang
metadata_index  Tier 3  indeks, routing, event, graph/import/ops pointer
needs_review    Tier 2  kandidat, belum aman dipakai final
raw_sample      Tier 2  raw evidence sample
llm_general     Tier 1  jawaban LLM/Nous/n8n/backfill, learning rendah
unverified      Tier 1  belum tervalidasi
```

Aturan overwrite ada di `architecture/scripts/hermes/lib/memory.ts`: tier lebih tinggi boleh menimpa tier rendah; tier rendah tidak boleh menimpa tier tinggi.

## Kenapa `canonical` dan `code` masih 0

1. Tidak ada writer yang pernah menyimpan `trustLabel: 'canonical'` atau `trustLabel: 'code'` ke `assistant_knowledge`.
2. `metadata-load.ts` hanya menulis `metadata_index` dan `curated`.
3. Learning loop `/api/audit/events` sengaja menulis `llm_general` untuk event `answer`, dan `metadata_index` untuk metrics. Ini by design supaya chat/Nous/n8n tidak bisa otomatis menjadi source of truth.
4. Orchestrator bisa menyimpan `needs_review`, `usable`, atau label critic lain, tapi tidak otomatis mempromosikan ke `canonical/code`.
5. Code = source of truth secara runtime/reconcile, tetapi hasil reconcile belum dipersist sebagai `trust_label='code'` di memory table.
6. PM decision docs ada, code evidence ada, tapi belum ada promotion gate yang mengambil evidence itu lalu menulis row canonical/code.

## Makna praktis

- `curated` bukan metadata biasa. Ia evidence bersih level tinggi, tetapi masih di bawah `canonical/code`.
- `metadata_index` bukan source of truth. Ia peta/pointer agar Hermes tahu harus cari ke mana.
- `llm_general` dari Nous/backfill bukan kebenaran. Ia history belajar: pertanyaan, jawaban, pola revisi, dan arah diskusi.
- Source of truth final baru terjadi kalau ada promotion gate:
  - PM approve decision -> `canonical`
  - repo live + test/reconcile verified -> `code`

## Flow target yang benar

```txt
1. Capture
   Nous/Hermes/n8n kirim event ke /api/audit/events.

2. Low-trust memory
   Semua event masuk feedback.
   Jawaban Nous/LLM masuk llm_general.
   Import/graph/ops masuk metadata_index.

3. Review
   Hermes memilih kandidat penting dari llm_general/metadata_index/curated.

4. Evidence check
   Untuk claim produk: repo_search/repo_read_file/reconcile_high_risk.
   Untuk decision: PM decision queue / FINAL_DECISIONS.

5. Promotion gate
   Jika PM-lock -> canonical.
   Jika code verified -> code.
   Jika belum final -> tetap curated/needs_review.

6. Retrieval
   Hermes jawab dengan prioritas:
   canonical > code > curated/usable > metadata_index > needs_review/raw_sample > llm_general.
```

## Next fix yang belum ada

Perlu `promotion gate` baru:

- `/api/memory/promote` untuk promote row tertentu ke `canonical`, `code`, atau `curated`.
- Wajib alasan + evidence.
- `canonical` wajib PM approval.
- `code` wajib path/file/test/reconcile evidence.
- Semua promotion tulis audit ledger.

Tanpa promotion gate ini, Hermes v2 memang akan terus punya banyak learning, tapi source-of-truth final tetap kosong.
