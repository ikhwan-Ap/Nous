# 01 — Core Principles

## Prinsip utama

```txt
1. Dokumen bukan kebenaran mutlak. Dokumen adalah evidence.
2. Kode bukan selalu benar. Kode adalah actual behavior.
3. Decision Log aktif adalah sumber kebenaran tertinggi setelah approval manusia.
4. Semua raw data masuk sebagai event.
5. CNS / Orchestrator adalah satu-satunya pengambil keputusan sistem.
6. Brain lain hanya sensor/analyzer/advisor.
7. Action Brain tidak boleh bergerak tanpa Action Queue.
8. High-risk action wajib human approval.
9. Feedback tidak boleh langsung mengubah policy.
10. Semua analyzer harus idempotent agar tidak event storm.
11. CNS mengambil keputusan normal dari Canonical State, bukan raw event.
12. Critical incident boleh bypass lewat Hot State, tapi hanya untuk escalate/freeze/notify.
```

## Authority order

Saat terjadi konflik antar evidence:

```txt
1. Explicit PM/Admin decision terbaru
2. Active Final Decision Log
3. Current code + passing tests + approved task
4. Canonical Project State
5. Recent task/PR/agent verified summary
6. Blueprint / architecture docs
7. SOP lama
8. Brainstorming / raw chat
9. Unverified agent output
```

## Kategori drift

```txt
DOCUMENTATION_DRIFT:
Dokumen stale, kode/test/decision terbaru sudah valid.

CODE_DRIFT:
Kode melanggar final decision aktif.

AMBIGUOUS_DRIFT:
Kode dan dokumen beda, tapi tidak ada keputusan final.

DECISION_GAP:
Ada perubahan nyata, tapi tidak ada keputusan eksplisit.

INTENTIONAL_TECH_DEBT:
Tim sengaja menahan arsitektur lama sampai release atau milestone tertentu.
```

## Human-in-the-loop rule

```txt
Jika action mengubah code, data, deployment, billing, auth, payment, stock, refund, tenant, branch, atau production:
→ wajib human approval.
```

## AI autonomy boundary

Hermes boleh otomatis:

```txt
- membuat risk report
- membuat task low-risk
- membuat checklist
- membuat draft doc update
- membuat agent brief
```

Hermes tidak boleh otomatis:

```txt
- merge main
- deploy production
- run destructive command
- migrate production DB
- modify high-risk code path tanpa approval
- mengubah final decision tanpa /decide
- mengubah hard guardrails
```
