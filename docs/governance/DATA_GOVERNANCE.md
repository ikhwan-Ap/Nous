# Data Governance

Dokumen ini mengatur bagaimana Hermes menerima, membaca, meringkas, menyimpan, dan memakai data proyek besar.

## Goal

Data proyek besar harus bisa dimasukkan ke Hermes tanpa membuat agent salah konteks, overfit ke dokumen lama, membocorkan data sensitif, atau kehilangan traceability.

## Data Classification

| Class | Meaning | Example | Handling |
|---|---|---|---|
| public | Aman dibagikan | README publik, docs umum | Boleh diringkas |
| internal | Data kerja internal | roadmap, task, SOP | Boleh dipakai untuk konteks |
| confidential | Data bisnis/arsitektur sensitif | pricing, customer logic, architecture private | Perlu approval sebelum ingest besar |
| restricted | Secret/high-risk | token, password, private key, production credential | Tidak boleh disimpan di markdown |

## Data Source Types

```txt
- architecture docs
- product docs
- database schema
- API docs
- source code summary
- task/issue backlog
- decision log
- risk register
- test report
- deployment notes
- business rules
- customer/support findings
```

## Ingestion Rule

Data proyek besar tidak langsung dimasukkan penuh. Gunakan tahap berikut:

```txt
1. Identify source
2. Classify sensitivity
3. Define purpose
4. Summarize structure
5. Extract decisions/rules/risks
6. Link evidence
7. Mark freshness
8. Add audit entry
```

## RAG/Postgre Boundary

```txt
Allowed now:
- metadata-only registry scaffold
- authority/conflict/retrieval allowlist tables
- clean-summary references
- dry-run retrieval tests with citations

Blocked now:
- raw 1k MD vector ingestion
- Postgre canonical import from raw MD
- agent answer generation from unfiltered raw documents
- automatic promotion of clean summaries without PM review
```

## Recommended Data Entry Format

```txt
ID:
Source:
Owner:
Classification:
Purpose:
Related task:
Related decision:
Related risk:
Freshness:
Summary:
Key rules:
Open questions:
Evidence links:
```

## Data Freshness Values

```txt
fresh
likely_current
stale
unknown
superseded
```

## Data Trust Levels

```txt
canonical
high
medium
low
unverified
```

## Source Authority Order

Saat data konflik:

1. PM/Admin decision terbaru.
2. Locked decisions / ADR / final contracts.
3. Live project state.
4. Kode aktual + test + approved task.
5. `hermes-mapping/mapping` authority/conflict/retrieval control layer.
6. Canonical State jika Phase 2 sudah aktif.
7. Root markdown memory Phase 0.
8. Architecture docs.
9. SOP lama.
10. Chat/raw notes.
11. Output agent belum diverifikasi.

## Large Project Data Strategy

Untuk proyek besar, jangan mulai dari semua data sekaligus. Mulai dari data yang menentukan safety:

### Batch 1 — Identity and Boundaries

```txt
project identity
business goal
users/roles
critical modules
forbidden scope
current active milestone
```

### Batch 2 — Final Decisions

```txt
approved architecture decisions
business rules
security rules
data ownership rules
integration constraints
```

### Batch 3 — Operational State

```txt
active tasks
known blockers
known risks
current sprint/focus
pending approvals
```

### Batch 4 — Technical Map

```txt
module map
database entities
API boundaries
integration map
test strategy
```

### Batch 5 — Actual Evidence

```txt
git diff summary
test result summary
incident logs summary
agent run summary
audit result
```

## Data Validation Questions

Sebelum data dipakai agent, jawab:

```txt
1. Dari mana data ini berasal?
2. Apakah masih berlaku?
3. Apakah bertentangan dengan final decision?
4. Apakah ada bagian restricted?
5. Untuk keputusan/task apa data ini dipakai?
6. Apakah perlu approval untuk menyimpannya?
7. Bagaimana cara mengecek kebenarannya?
```

## Restricted Data Rule

Jangan tulis ke markdown:

```txt
- API key
- token
- password
- private key
- database credential
- production secret
- customer private data mentah
- payment credential
```

Jika agent menemukan restricted data:

```txt
1. Jangan salin nilainya.
2. Catat hanya jenis risikonya.
3. Minta user memindahkan ke secret manager/env yang aman.
4. Tambahkan audit entry.
```

## Bulk Markdown Rule

Jika ada 1k+ markdown bercampur antara konteks awal, perkembangan flow, pondasi yang tumbuh, rencana masa depan, draft, batal, dan dokumen valid, gunakan `BULK_MARKDOWN_INGESTION.md`. Treat it as an evolution corpus, not as bad data.

Aturan utama:

```txt
- semua MD dianggap evolution evidence dulu
- jangan jadikan source of truth aktif langsung
- lakukan inventory sebelum klasifikasi
- lakukan safety scan sebelum extraction
- tandai canonical/foundation/evolution/future/cancelled/superseded/conflicting/stale
- canonical/high trust masuk aturan aktif
- contextual/evolution/future masuk konteks evolusi, bukan aturan aktif
- RAG/retrieval hanya boleh setelah metadata trust/freshness/category/lifecycle tersedia
```

## Data Audit Requirement

Setiap batch data besar wajib punya entry di `AGENT_AUDIT_LEDGER.md` dengan verdict awal `needs_human_review` sampai diverifikasi PM/User.
