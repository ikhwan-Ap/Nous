# Plan Critique

Dokumen ini mengkritik plan Hermes saat ini agar tidak terlihat seolah sudah production-grade padahal masih Phase 0.

## Verdict Singkat

Plan saat ini sudah benar untuk fondasi, tetapi belum cukup untuk kondisi multi-agent dan proyek besar.

Status sebenarnya:

```txt
Foundation: cukup baik
Multi-agent governance: belum cukup sebelum registry dibuat
Data besar: belum aman sebelum intake protocol aktif
Visual monitoring: belum tersedia
RAG/knowledge retrieval: belum dibutuhkan sekarang, tapi akan penting setelah data mulai banyak
Production automation: belum boleh
```

## Yang Sudah Sesuai

| Area | Penilaian | Alasan |
|---|---|---|
| Phase order | Sesuai | Mulai dari markdown memory sebelum Telegram/Event Store |
| Guardrail | Sesuai | Agent dilarang lompat phase dan high-risk action wajib approval |
| Audit | Sesuai awal | Sudah ada `AGENT_AUDIT_LEDGER.md` untuk cek benar/salah |
| Data governance | Sesuai awal | Sudah ada klasifikasi public/internal/confidential/restricted |
| Authority order | Sesuai | Decision final lebih tinggi dari output agent |

## Kekurangan Besar

### 1. Belum cukup untuk 3+ agent

Plan awal hanya mengatur agent secara umum. Untuk 3 agent atau lebih, Hermes perlu:

```txt
- agent registry
- role per agent
- allowed scope per agent
- forbidden scope per agent
- handoff rule
- reviewer/auditor rule
- conflict resolution
- output scoring
```

Tanpa ini, 3 agent bisa saling menimpa keputusan, mengulang pekerjaan, atau membuat klaim berbeda.

### 2. Belum ada visual monitoring

Jika Hermes hanya markdown, user sulit melihat:

```txt
- phase sekarang
- task aktif
- risk aktif
- agent mana sedang melakukan apa
- keputusan mana yang final
- data mana yang masih unverified
```

Visual monitoring perlu dibuat bertahap. Tidak harus langsung dashboard besar.

### 3. Belum ada data intake protocol yang cukup praktis

`DATA_GOVERNANCE.md` sudah mengatur konsep, tetapi user masih butuh urutan praktis:

```txt
apa yang diberikan dulu
formatnya seperti apa
berapa banyak
apa yang tidak boleh dikirim
kapan masuk RAG/retrieval
```

### 4. Belum ada scoring multi-agent

Audit ledger sudah ada, tetapi belum ada scorecard untuk agent.

Agent perlu dinilai dari:

```txt
accuracy
scope control
evidence quality
risk awareness
verification discipline
handoff quality
```

### 5. Belum ada runtime observability

Phase 0 masih manual. Ini aman, tapi belum bisa memantau otomatis. Untuk saat ini, visual bisa berupa markdown dashboard dulu.

## Kritik Terhadap Risiko User

Kekhawatiran bahwa agent tidak berkembang sesuai phase itu valid.

Penyebab paling mungkin:

```txt
1. Agent menerima task tanpa membaca tracker.
2. Agent besar merasa bisa langsung membangun CNS/Risk Brain.
3. Data proyek besar dimasukkan tanpa klasifikasi.
4. Multi-agent tidak punya pembagian peran.
5. Tidak ada visual status yang mudah dibaca.
6. Tidak ada audit rutin terhadap output agent.
```

Mitigasi:

```txt
1. Wajibkan agent registry.
2. Wajibkan task memakai ID.
3. Wajibkan output agent masuk audit ledger.
4. Buat visual monitoring markdown dulu.
5. Masukkan data proyek secara batch.
6. Tunda RAG sampai knowledge base cukup banyak dan terstruktur.
```

## Jawaban: Apakah Plan Ini Sudah Sesuai?

Ya, untuk Phase 0 awal.

Belum cukup jika langsung dipakai untuk:

```txt
- 3+ agent paralel
- proyek besar penuh
- visual dashboard
- retrieval/RAG
- autonomous action
- production-grade orchestration
```

Maka plan harus diperluas dengan:

```txt
MULTI_AGENT_REGISTRY.md
PROJECT_DATA_INTAKE.md
VISUAL_MONITORING_PLAN.md
PLAN_CRITIQUE.md
```

## Jawaban: Apakah Hermes Bisa Mengelola 3+ Agent?

Bisa, tetapi jangan langsung sebagai autonomous orchestrator.

Urutan aman:

```txt
Phase 0: multi-agent registry manual
Phase 1: Telegram command untuk assign/check status
Phase 2: event store untuk agent runs
Phase 3: summarizer/noise filter agent output
Phase 4: scoring + risk classification
Phase 5: CNS orchestration
```

## Jawaban: Mulai Dari Proyek Langsung Atau Pengetahuan Dulu?

Mulai dari pengetahuan dulu, bukan seluruh proyek langsung.

Urutan terbaik:

```txt
1. Identitas proyek
2. Tujuan bisnis
3. Role user
4. Modul kritikal
5. Forbidden scope
6. Keputusan final yang sudah ada
7. Risiko paling berbahaya
8. Task aktif
9. Baru technical map/code summary
10. Baru data besar/RAG
```

Jangan mulai dari seluruh source code atau semua dokumen. Itu membuat Hermes cepat penuh noise dan agent mudah salah prioritas.

## Kapan RAG/ROG Dibutuhkan?

RAG/retrieval belum wajib di awal.

Dibutuhkan saat:

```txt
- dokumen proyek sudah banyak
- agent mulai sering lupa konteks
- banyak modul dan decision yang saling terkait
- perlu mencari evidence cepat
- data tidak muat dalam satu brief
- multi-agent butuh knowledge base yang sama
```

Belum dibutuhkan jika:

```txt
- project identity belum jelas
- decision log belum ada
- risk register belum matang
- task ledger belum aktif
- data belum diklasifikasi
```

## Revised Direction

Hermes sekarang sebaiknya masuk:

```txt
Phase 0.1 — Root memory
Phase 0.2 — Multi-agent registry
Phase 0.3 — Data intake protocol
Phase 0.4 — Manual visual dashboard
Phase 0.5 — Agent brief + audit loop
Phase 1 — Telegram controller
Phase 2 — Event Store + Canonical State
```
