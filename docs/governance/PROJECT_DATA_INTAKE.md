# Project Data Intake

Dokumen ini menjawab apa yang harus diberikan di awal saat Hermes mulai mengenal proyek besar.

## Answer Singkat

Jangan berikan seluruh proyek langsung.

Berikan pengetahuan dasar dulu dalam batch kecil, lalu baru technical map, lalu baru code/data besar.

Urutan terbaik:

```txt
1. Project identity
2. Business goal
3. User roles
4. Critical modules
5. Forbidden scope
6. Final decisions
7. Active tasks
8. Known risks
9. Technical map
10. Code/schema summary
11. Actual evidence
```

## Batch 0 — Safety First

Wajib sebelum data besar:

```txt
- nama proyek
- tujuan utama
- siapa user utama
- modul paling berbahaya
- apa yang tidak boleh disentuh agent
- apakah ada data sensitif/restricted
```

## Batch 1 — Basic Knowledge

User berikan dalam format bebas atau tabel:

```txt
Project name:
What the project does:
Target users:
Main business flow:
Current milestone:
Biggest concern:
```

## Batch 2 — Boundaries

```txt
Critical modules:
Forbidden actions:
Sensitive data types:
Production constraints:
Known technical debt:
```

## Batch 3 — Decisions

```txt
Decision:
Reason:
Who decided:
When:
Still active: yes/no/unknown
Affected module:
```

## Batch 4 — Tasks and Risks

```txt
Active tasks:
Blocked tasks:
Known bugs:
Known risks:
Launch blockers:
```

## Batch 5 — Technical Map

Baru setelah Batch 0-4 cukup jelas:

```txt
Stack:
Modules:
Database entities:
API routes:
Integrations:
Test strategy:
Deployment flow:
```

## Batch 6 — Code/Data Evidence

Baru setelah technical map jelas:

```txt
repository summary
git diff summary
schema summary
test result summary
incident summary
agent run result
```

## What Not To Send Early

Jangan mulai dari:

```txt
- seluruh source code tanpa konteks
- semua chat panjang
- semua log runtime
- credential/token/password
- customer private data mentah
- dokumen lama tanpa status freshness
```

## Intake Approval Rule

Butuh approval jika data:

```txt
- confidential
- restricted
- berisi customer/private/business sensitive info
- akan dipakai lintas agent
- akan masuk RAG/retrieval store
```

## Minimal First Input From User

Untuk mulai paling aman, user cukup berikan:

```txt
1. Nama proyek target
2. Deskripsi 5-10 kalimat
3. 5 modul paling penting
4. 5 hal yang agent tidak boleh sentuh
5. 5 keputusan final yang sudah pasti
6. 5 risiko terbesar
7. 5 task aktif
```

## Intake Record Format

```txt
Intake ID:
Date:
Source owner:
Classification:
Batch:
Summary:
Key decisions extracted:
Key risks extracted:
Open questions:
Stored in:
Audit ID:
```

## After Intake

Setelah setiap intake:

```txt
1. Update PROJECT_CONTEXT.md
2. Update ACTIVE_STATE.md
3. Update FINAL_DECISIONS.md jika ada keputusan final
4. Update TASK_LEDGER.md jika ada task
5. Update RISK_REGISTER.md jika ada risiko
6. Update AGENT_AUDIT_LEDGER.md
7. Re-brief agent jika terdampak
```
