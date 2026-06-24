# Bulk Markdown Ingestion Protocol

Dokumen ini mengatur cara Hermes menerima 1k+ file markdown sebagai **evolution corpus**: kumpulan sejarah perkembangan proyek yang berisi konteks awal, ide yang kemudian berkembang, flow yang berubah, keputusan yang batal, draft, dan dokumen yang masih valid.

## Core Rule

Jangan jadikan 1k+ markdown sebagai source of truth langsung.

Semua markdown harus dianggap sebagai evidence evolusi sampai melewati proses klasifikasi. Artinya dokumen tersebut bisa sangat berguna, tetapi belum otomatis menjadi aturan aktif.

```txt
Raw MD files
→ inventory
→ classify
→ freshness check
→ conflict detection
→ extract durable knowledge
→ human review for important decisions
→ canonical memory update
→ optional RAG/retrieval index
```

## Why This Matters

1k+ MD bukan aset buruk. Justru itu bisa menjadi sejarah perkembangan proyek yang sangat berharga.

Yang berbahaya bukan isi MD-nya, tetapi jika agent tidak tahu lifecycle dokumen tersebut.

Tanpa lifecycle metadata, agent bisa:

```txt
- mengikuti flow lama yang sebenarnya sudah berevolusi
- menghidupkan keputusan yang sudah diganti
- menganggap draft eksplorasi sebagai final
- kehilangan alasan kenapa arsitektur berubah
- mencampur future plan dengan kondisi aktual
- gagal melihat fondasi awal yang masih relevan
```

Dengan klasifikasi yang benar, 1k+ MD bisa menjadi:

```txt
- timeline evolusi proyek
- sumber keputusan historis
- peta perubahan flow
- daftar ide future candidate
- evidence kenapa fitur/arsitektur berubah
- bahan RAG yang aman dan kaya konteks
```

## Ingestion Modes

| Mode | Use Case | Output |
|---|---|---|
| inventory_only | pertama kali scan | daftar file + metadata |
| classify_only | memilah dokumen | kategori, freshness, trust |
| extract_only | ambil pengetahuan penting | decisions, rules, risks, modules |
| review_queue | butuh manusia | konflik, decision gap, high-risk docs |
| canonicalize | update memory resmi | update root markdown |
| index_for_rag | setelah bersih | searchable knowledge base |

## Document Classification

Setiap MD wajib diberi kategori:

```txt
canonical_candidate: kemungkinan masih valid untuk aturan aktif
foundation_context: fondasi awal yang masih menjelaskan alasan desain sekarang
evolution_step: tahap perkembangan yang pernah benar pada masanya
historical_context: berguna sebagai sejarah, bukan aturan aktif
future_candidate: ide masa depan yang mungkin dipakai nanti
draft: ide/rencana belum final
cancelled: tidak jadi/sudah batal
superseded: diganti dokumen/keputusan baru
conflicting: bertentangan dengan dokumen/decision lain
unknown: belum bisa diklasifikasi
noise: tidak relevan/terlalu teknis/generated
restricted_risk: berpotensi mengandung secret/data sensitif
```

## Freshness Values

```txt
current: jelas sedang berlaku
fresh: baru dan mungkin berlaku
likely_current: kemungkinan masih berlaku
historical_valid: pernah benar pada fase tertentu, berguna untuk memahami evolusi
future_candidate: belum berlaku sekarang, mungkin relevan nanti
stale: kemungkinan lama/tidak sesuai kondisi sekarang
superseded: sudah diganti
cancelled: sudah batal
unknown: tanggal/status tidak jelas
```

## Trust Levels

```txt
canonical: sudah disetujui masuk memory resmi
high: kuat, ada evidence dan tidak konflik
medium: berguna tapi belum final
contextual: berguna untuk memahami sejarah/perubahan, bukan aturan aktif
low: draft atau konteks lemah
unverified: belum diperiksa
rejected: tidak boleh dipakai untuk keputusan aktif
```

## Required Metadata Per File

```txt
file_path:
title:
detected_date:
explicit_date:
author/source:
category:
freshness:
trust_level:
project/module:
summary:
key_claims:
decisions_found:
risks_found:
conflicts_found:
evolution_relation:
valid_for_phase:
valid_until:
future_relevance:
needs_human_review:
recommended_action:
```

## Batch Strategy For 1k+ MD

Jangan proses semua untuk canonical memory sekaligus.

### Batch A — Inventory

Tujuan:

```txt
- hitung total file
- daftar folder
- cari nama file penting
- cari tanggal/status di judul/content
- deteksi kemungkinan duplicate
```

Output:

```txt
BULK_MD_INVENTORY.md
```

### Batch B — Safety Scan

Cari:

```txt
- secret/token/password/API key
- production credential
- customer data
- payment/private data
- destructive instruction
```

Output:

```txt
BULK_MD_SAFETY_REPORT.md
```

### Batch C — Authority Extraction

Cari dokumen berisi:

```txt
- final decision
- approved architecture
- current roadmap
- active business rules
- cancelled/superseded statements
```

Output:

```txt
BULK_MD_AUTHORITY_CANDIDATES.md
```

### Batch D — Knowledge Clustering

Kelompokkan berdasarkan:

```txt
- module
- feature
- architecture
- business rule
- risk
- user flow
- integration
- data model
```

Output:

```txt
BULK_MD_KNOWLEDGE_CLUSTERS.md
```

### Batch E — Evolution Mapping

Petakan perkembangan:

```txt
- dari flow awal ke flow baru
- dari ide kecil ke pondasi besar
- dari draft ke approved
- dari monolith idea ke architecture matang
- dari cancelled idea ke future candidate
- dari problem awal ke solution sekarang
```

Output:

```txt
BULK_MD_EVOLUTION_MAP.md
```

### Batch F — Conflict Review

Cari konflik dan perubahan lifecycle:

```txt
- flow lama vs flow baru
- jadi vs tidak jadi
- architecture lama vs baru
- rule lama vs final decision
- draft vs approved
- current implementation vs future candidate
```

Output:

```txt
BULK_MD_CONFLICT_REVIEW.md
```

### Batch G — Canonicalization

Hanya setelah review:

```txt
- update PROJECT_CONTEXT.md
- update FINAL_DECISIONS.md
- update RISK_REGISTER.md
- update TASK_LEDGER.md
- update module knowledge docs jika diperlukan
```

## What Goes Into Hermes Memory

Masuk memory resmi sebagai aturan aktif:

```txt
- keputusan final aktif
- business rule yang masih berlaku
- module map yang tidak konflik
- risk yang masih relevan
- task/current milestone
- forbidden scope
- known cancelled decisions
```

Masuk memory resmi sebagai konteks evolusi:

```txt
- foundation_context yang menjelaskan alasan desain
- evolution_step yang pernah benar pada fasenya
- future_candidate yang disetujui sebagai kemungkinan arah nanti
- historical_context yang penting untuk memahami perubahan
```

Tidak langsung masuk memory resmi:

```txt
- brainstorming tanpa owner/tanggal
- draft yang belum jelas statusnya
- flow yang sudah batal tapi belum punya hubungan evolusi
- asumsi agent lama tanpa evidence
- dokumen tanpa tanggal/status
- dokumen konflik yang belum direview
```

## RAG/Knowledge Retrieval Rule

RAG runtime penuh boleh dibuat setelah minimal:

```txt
1. inventory selesai
2. safety scan selesai
3. kategori dokumen tersedia
4. freshness/trust metadata tersedia
5. cancelled/superseded/evolution/future docs ditandai
6. retrieval bisa filter berdasarkan trust/freshness/category/lifecycle
```

RAG tidak boleh mengambil semua markdown mentah tanpa filter.

Yang boleh dibuat sekarang hanya scaffold metadata:

```txt
- document path/title/status/category/freshness/trust
- authority tier reference
- conflict ID reference
- retrieval allow/block policy
- clean summary pointer
- source citation pointer
```

Jika RAG dibuat terlalu awal, agent akan mengambil dokumen lama dan menganggapnya benar.

## Retrieval Filter Requirement

Jika nanti RAG aktif, query agent harus memprioritaskan:

```txt
trust_level: canonical/high
freshness: fresh/likely_current
category: canonical_candidate/foundation_context
```

Dan harus menurunkan prioritas:

```txt
category: draft/historical_context/evolution_step/future_candidate/superseded/cancelled/conflicting
freshness: stale/unknown/historical_valid/future_candidate
trust_level: contextual/low/unverified/rejected
```

## Human Review Required

Wajib review manusia untuk dokumen yang:

```txt
- mengubah business flow utama
- mengubah architecture utama
- menyentuh auth/payment/billing/tenant/security
- bertentangan dengan final decision
- mengandung kata final/approved tapi tidak jelas tanggal/owner
- menyebut tidak jadi/cancelled/superseded
- berisi foundation awal yang mungkin masih memengaruhi desain sekarang
- berisi future candidate yang mungkin akan diaktifkan nanti
```

## Suggested Folder Handling

Jika user punya folder 1k+ MD, jangan langsung dipindah ke root Hermes.

Rekomendasi struktur:

```txt
knowledge/raw_md/
knowledge/reports/
knowledge/canonical/
knowledge/rejected/
knowledge/review_queue/
```

Phase 0 cukup membuat report dan metadata. Setelah control layer siap, Phase 1 boleh membuat RAG/Postgre metadata scaffold, tetapi belum boleh raw RAG atau Postgre raw canonical import.

## Initial Command Goal

Pertama kali terhadap 1k+ MD, Hermes hanya boleh menjawab:

```txt
Apa saja dokumennya?
Mana yang berisiko?
Mana kandidat canonical?
Mana foundation context?
Mana evolution step?
Mana future candidate?
Mana yang konflik/stale/batal?
Apa yang perlu review manusia?
```

Belum boleh:

```txt
- mengambil kesimpulan final proyek
- mengubah final decision otomatis
- menganggap semua dokumen valid
- membangun agent behavior dari dokumen mentah
```

## Output Reports To Create

```txt
BULK_MD_INVENTORY.md
BULK_MD_SAFETY_REPORT.md
BULK_MD_AUTHORITY_CANDIDATES.md
BULK_MD_KNOWLEDGE_CLUSTERS.md
BULK_MD_EVOLUTION_MAP.md
BULK_MD_CONFLICT_REVIEW.md
BULK_MD_CANONICALIZATION_PLAN.md
```

## Decision Needed From User

Sebelum ingestion dimulai, user perlu menentukan:

```txt
1. Folder 1k+ MD berada di mana?
2. Apakah boleh discan otomatis?
3. Apakah ada data sensitif/customer/secret?
4. Apakah semua MD satu proyek atau multi-proyek?
5. Apakah ada folder yang harus dikecualikan?
6. Apakah ingin inventory dulu saja atau sampai classify?
```
