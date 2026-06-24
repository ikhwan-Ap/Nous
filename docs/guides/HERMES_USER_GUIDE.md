# Hermes User Guide

Panduan ini menjelaskan cara memakai Hermes dari sisi PM/User agar pengembangan tetap sesuai phase dan agent tidak bergerak liar.

## Dokumen Yang Perlu Anda Buka Harian

Urutan paling praktis:

```txt
1. HERMES_DASHBOARD.md
2. PHASE_GATE_CHECKLIST.md
3. TASK_LEDGER.md
4. RISK_REGISTER.md
5. FINAL_DECISIONS.md
```

Jika ingin melihat aturan lengkap:

```txt
6. AGENT_RULES.md
7. MULTI_AGENT_REGISTRY.md
8. DATA_GOVERNANCE.md
9. PROJECT_CHANGE_CONTROL.md
10. BULK_MARKDOWN_INGESTION.md
```

## Cara Pakai Harian

### 1. Cek status Hermes

Buka:

```txt
HERMES_DASHBOARD.md
```

Lihat:

```txt
- current mode
- phase gate status
- active tasks
- active risks
- pending approvals
- active agents
- data intake status
```

Jika status masih `YELLOW` atau `RED`, jangan naik phase dulu.

## 2. Menentukan Apakah Phase Lulus

Buka:

```txt
PHASE_GATE_CHECKLIST.md
```

Gunakan verdict:

```txt
PASS: boleh naik phase
CONDITIONAL_PASS: boleh lanjut terbatas
FAIL: belum boleh naik phase
BLOCKED: butuh keputusan Anda
```

Agent boleh memberi rekomendasi verdict, tetapi keputusan final tetap Anda.

## 3. Memberi Task Ke Agent

Jangan beri task terlalu bebas seperti:

```txt
bangun semua sistem Hermes
```

Gunakan format:

```txt
Task:
Tujuan:
Scope yang boleh:
Scope yang dilarang:
Data/dokumen yang boleh dipakai:
Butuh approval: yes/no
Output yang diharapkan:
```

Contoh:

```txt
Task: Inventory 1k+ MD
Tujuan: mengetahui daftar dokumen dan kategori awal
Scope yang boleh: scan nama file, folder, metadata, ringkasan ringan
Scope yang dilarang: membuat final decision atau RAG
Data/dokumen yang boleh dipakai: folder knowledge/raw_md
Butuh approval: yes
Output: BULK_MD_INVENTORY.md
```

## 4. Jika Ada Keputusan Final

Masukkan ke:

```txt
FINAL_DECISIONS.md
```

Format minimal:

```txt
Decision:
Reason:
Scope:
Status: active
Review trigger:
```

Agent tidak boleh menganggap keputusan final jika belum dicatat di sini atau belum Anda approve eksplisit.

## 5. Jika Proyek Berubah

Buka:

```txt
PROJECT_CHANGE_CONTROL.md
```

Gunakan flow:

```txt
change detected
→ classify
→ impact review
→ authority check
→ phase impact check
→ update task/risk/decision
→ re-brief agent
```

Jika perubahan besar, jangan langsung lanjut task lama. Re-brief agent dulu.

## 6. Jika Memakai 3+ Agent

Buka:

```txt
MULTI_AGENT_REGISTRY.md
```

Isi nama/role nyata:

```txt
A-001: planner/executor
A-002: auditor/summarizer
A-003: architect/data steward
```

Flow aman:

```txt
Planner → Executor → Auditor → PM approve/reject
```

Jangan biarkan dua executor mengubah scope yang sama tanpa reviewer.

## 7. Jika Ingin Memasukkan Data Proyek Besar

Mulai dari:

```txt
PROJECT_DATA_INTAKE.md
```

Jangan langsung seluruh repo/data.

Berikan dulu Batch 0-1:

```txt
1. Nama proyek
2. Deskripsi 5-10 kalimat
3. Modul paling penting
4. Hal yang tidak boleh disentuh agent
5. Keputusan final awal
6. Risiko terbesar
7. Task aktif
```

## 8. Jika Ingin Memberi 1k+ Markdown

Buka:

```txt
BULK_MARKDOWN_INGESTION.md
```

Jangan langsung jadikan memory/RAG.

Urutan aman:

```txt
1. inventory
2. safety scan
3. classify lifecycle
4. evolution map
5. conflict review
6. human review
7. canonicalization
8. optional RAG
```

Kategori penting:

```txt
canonical_candidate
foundation_context
evolution_step
future_candidate
historical_context
draft
cancelled
superseded
conflicting
unknown
```

## 9. Kapan RAG Boleh Dibuat

RAG belum untuk awal.

RAG boleh jika:

```txt
- inventory selesai
- safety scan selesai
- metadata trust/freshness/category/lifecycle tersedia
- cancelled/superseded/conflicting sudah ditandai
- retrieval bisa filter dokumen
```

Jika tidak, agent bisa mengambil dokumen lama sebagai kebenaran aktif.

## 10. Cara Mengecek Agent Benar/Salah

Buka:

```txt
AGENT_AUDIT_LEDGER.md
```

Cek:

```txt
- evidence ada atau tidak
- scope sesuai atau tidak
- phase sesuai atau tidak
- risk dicatat atau tidak
- approval dibutuhkan atau tidak
- data sudah classified atau belum
```

Verdict:

```txt
correct
partially_correct
incorrect
unverified
needs_human_review
```

## 11. Apa Yang Saat Ini Belum Boleh

Selama Phase 1 belum full PASS dan Phase 2 masih metadata-scaffold only:

```txt
- jangan aktifkan CNS otomatis
- jangan aktifkan Action Brain auto-patch
- jangan buat RAG dari 1k MD mentah
- jangan import raw MD ke Postgre canonical state
- jangan buat Telegram sebagai decision maker
- jangan jalankan Event Store sebagai source of truth utama
- jangan biarkan agent mengubah final decision sendiri
```

## 12. Langkah Anda Berikutnya

Agar Hermes bisa naik dari development trial ke phase berikutnya, Anda perlu memberi atau approve:

```txt
1. Runtime Telegram nyata sudah nyaman dipakai
2. `/decide` UX final
3. 3 agent yang dipakai dan peran masing-masing jika multi-agent diaktifkan
4. RAG/Postgre metadata scaffold plan
5. Filter authority/freshness/trust untuk retrieval
6. PM review clean summary high-risk domain
7. Konfirmasi raw RAG/Postgre raw import tetap blocked
```

Setelah itu agent bisa mulai memantau dan memberi rekomendasi PASS/FAIL per phase.
