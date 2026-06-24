# Hermes Core Structure

Dokumen ini menjelaskan posisi Hermes jika dipisah dari project utama, terutama saat nanti mulai mencoba RAG/retrieval.

## Prinsip Utama

Hermes sebaiknya punya **core** sendiri, tetapi core itu tidak langsung berarti CNS/action automation.

Pada awalnya, `core` cukup berarti:

```txt
- aturan phase
- data governance
- ingestion pipeline
- metadata classifier
- retrieval guard
- audit ledger
- project adapter
```

Belum berarti:

```txt
- auto decision engine
- auto patch
- CNS penuh
- action brain runtime
```

## Recommended Folder Layout

Jika Hermes dipisah dari project utama:

```txt
JS-Project/
├─ hermes/
│  ├─ core/
│  │  ├─ ingestion/
│  │  ├─ retrieval/
│  │  ├─ governance/
│  │  ├─ audit/
│  │  └─ adapters/
│  ├─ projects/
│  │  └─ project-slug/
│  │     ├─ PROJECT_CONTEXT.md
│  │     ├─ ACTIVE_STATE.md
│  │     ├─ FINAL_DECISIONS.md
│  │     ├─ TASK_LEDGER.md
│  │     ├─ RISK_REGISTER.md
│  │     └─ DATA_INTAKE.md
│  ├─ knowledge/
│  │  ├─ raw_md/
│  │  ├─ reports/
│  │  ├─ review_queue/
│  │  ├─ canonical/
│  │  └─ indexes/
│  └─ architecture/
│
├─ project-utama/
│  └─ source code aplikasi
│
└─ other-projects/
```

## Hermes Core vs Project Memory

| Area | Fungsi | Contoh |
|---|---|---|
| `core/` | logic reusable Hermes | ingestion, retrieval, audit, classifier |
| `projects/<slug>/` | memory spesifik proyek | decisions, risks, active state |
| `knowledge/raw_md/` | evolution corpus mentah | 1k+ MD |
| `knowledge/reports/` | hasil inventory/classify | inventory, safety report, evolution map |
| `knowledge/canonical/` | knowledge yang sudah disetujui | business rules, module map |
| `project-utama/` | aplikasi sebenarnya | source code app |

## Saat Mencoba RAG

RAG sebaiknya tidak langsung membaca semua file mentah.

Urutan aman:

```txt
1. raw_md masuk knowledge/raw_md
2. inventory dibuat
3. safety scan dibuat
4. lifecycle classification dibuat
5. evolution map dibuat
6. canonical/review queue dipisah
7. baru retrieval index dibuat
```

## Minimal RAG Core

Jika nanti membuat RAG core, mulai dari komponen kecil:

```txt
core/ingestion/inventory
core/ingestion/safety_scan
core/ingestion/classifier
core/retrieval/index_builder
core/retrieval/query_filter
core/retrieval/citation_guard
core/audit/retrieval_audit
```

## Retrieval Guard

RAG harus memfilter dokumen berdasarkan:

```txt
project_id
category
trust_level
freshness
lifecycle
module
phase
```

Jangan izinkan query mengambil:

```txt
cancelled
rejected
restricted_risk
conflicting tanpa review
superseded sebagai aturan aktif
```

Dokumen seperti `foundation_context`, `evolution_step`, dan `future_candidate` boleh dipakai sebagai konteks, tetapi harus diberi label jelas.

## Jawaban Singkat

Ya, jika Hermes dipakai lintas project dan nanti mencoba RAG, sebaiknya ada `core`.

Tapi `core` awal adalah **knowledge governance core**, bukan automation brain.

Core pertama yang aman:

```txt
ingestion + classification + retrieval guard + audit
```

Core yang ditunda:

```txt
CNS + Risk Brain otomatis + Action Brain + auto-patch
```
