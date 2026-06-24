# Hermes Checkpoint — 2026-06-07 Composer Wiring + Raw Sample

## Status

```txt
CHECKPOINT_COMPOSER_WIRING_AND_RAW_SAMPLE_DONE
Runtime: HERMES_RUNTIME_ENABLED=true (analysis_with_policy)
Autonomous: HERMES_AUTONOMOUS_ENABLED=false (PM disengaja matikan, posture aman)
Write project code: false (executor wiring A8 belum)
Raw 1k full RAG: BLOCKED (hanya batch_1 authority-filtered yang eligible)
```

## Selesai sesi ini

| # | Item | Bukti |
|---|------|-------|
| #1 | /api/compose endpoint wire mission classifier + context pack + advisor loop + persona | commit `c2c72ba` |
| #2 | raw-sample-inject script + tier raw_sample=2 + secret guard | commit `30f1618` |

## Smoke test composer (live)

| Input | Mission | Verdict | Posture | Bukti acceptance |
|-------|---------|---------|---------|-----------------|
| "cek RBAC cashier role" | smartpos_analysis | ALLOW_READ_ONLY | answer | 8 evidence hits, P-005 gate |
| "kerjakan C-016 sekarang" | smartpos_execution | BLOCKED | ask_decision | matchedBoundary HERMES_MISSION_BOUNDARY, evidenceCount=0 |

PM persona patterns muncul di kedua response. PM activation required tertanda untuk C-016.

## Raw sample inject (live)

```txt
domain=rbac limit=3 -> ingested 3 raw_sample rows
secret-bearing skipped: 0
tier raw_sample=2 (di bawah curated/metadata, di atas llm_general)
analytics: rbac topic kini 7 rows; raw_sample 4 rows total
```

Raw_sample tidak menimpa entry tinggi: UPSERT guard menolak overwrite saat tier baru < tier lama.

## Test

```txt
193/193 unit test PASS
tsc --noEmit PASS
/api/compose smoke verified (analysis-only, runtime ENABLED)
```

## Posture

```txt
runtime ENABLED -> aksi dievaluasi terhadap policy matrix; PM tetap gate akhir
autonomous OFF (HERMES_AUTONOMOUS_ENABLED=false) -> tidak ada eksekusi otonom
writeAccess false -> tidak ada perubahan project code (A8 belum jadi)
PM_DECISION_QUEUE + TASK_LEDGER tetap tercatat sebagai sumber persona
HERMES_MISSION_BOUNDARY ditegakkan: C-016 tetap BLOCK tanpa aktivasi PM eksplisit
```

## Belum

```txt
- A8 executor handoff (dry-run mode dulu sebelum flag autonomous dibuka)
- A9 patterns dari regex hardcoded -> dinamis (extractor pattern)
- Wiring composer ke command Telegram /compose (sekarang baru API endpoint)
- Sample raw inject domain lain (payment, stock besar, dst)
```

## Next session

```txt
1. A8 dry-run: handoff template generator + mission classifier sebagai validator (no executor wiring nyata)
2. Sample raw inject untuk payment + stock (lebih banyak konten)
3. /compose command di Telegram (opsional)
```
