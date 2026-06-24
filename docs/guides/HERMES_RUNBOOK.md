# Hermes Runbook

Panduan ini menjelaskan cara menjalankan Hermes dari Phase 0 sampai Phase 2 secara praktis.

## Status Saat Ini

```txt
Current mode: DEVELOPMENT_MODE_PHASE_1_TELEGRAM_ASSISTANT_TRIAL
Phase 0: DRY_RUN_PASS
Phase 1: TRIAL_ACTIVE_CONTROL_LAYER_READY
Phase 2: METADATA_SCAFFOLD_ALLOWED
Phase 3+: LOCKED
RAG raw: BLOCKED
Postgre raw import: BLOCKED
Autonomous execution: BLOCKED
```

Hermes saat ini boleh dipakai untuk development-mode, Telegram PM assistant, planning, audit, dry-run, metadata classification, validation reports, dan RAG/Postgre metadata scaffold. Hermes belum boleh dipakai untuk raw RAG, Postgre canonical raw import, stock cutover, atau autonomous execution.

## Cara Menjalankan Phase 0

Tujuan Phase 0: membuat Hermes paham proyek tanpa membuat agent bergerak liar.

### Step 0 — Buka dashboard

Buka:

```txt
HERMES_DASHBOARD.md
```

Lihat:

```txt
- Phase Gate Status
- Active Risks
- Pending Approvals
- Data Intake Status
```

### Step 1 — Isi data proyek awal

Buka:

```txt
PROJECT_DATA_INTAKE.md
```

Isi minimal:

```txt
1. Nama proyek target
2. Deskripsi 5-10 kalimat
3. Modul paling penting
4. Hal yang tidak boleh disentuh agent
5. Keputusan final awal
6. Risiko terbesar
7. Task aktif
```

Setelah itu update:

```txt
PROJECT_CONTEXT.md
ACTIVE_STATE.md
FINAL_DECISIONS.md
TASK_LEDGER.md
RISK_REGISTER.md
```

### Step 2 — Isi 3 agent nyata

Buka:

```txt
MULTI_AGENT_REGISTRY.md
```

Isi:

```txt
Agent name/LLM:
Role:
Allowed scope:
Forbidden scope:
Auditor required:
```

Flow aman:

```txt
Planner → Executor → Auditor → PM approve/reject
```

### Step 3 — Tentukan folder 1k+ MD

Buka:

```txt
BULK_MARKDOWN_INGESTION.md
```

Anda perlu memberi approval:

```txt
Folder path:
Boleh inventory: yes/no
Boleh safety scan: yes/no
Ada secret/customer data: yes/no/unknown
Folder exclude:
```

Agent hanya boleh mulai dari:

```txt
inventory_only
```

Belum boleh:

```txt
RAG
canonical memory update
auto-final decision
```

### Step 4 — Jalankan audit Phase 0

Buka:

```txt
PHASE_GATE_CHECKLIST.md
```

Isi score:

```txt
2 = lengkap dan terbukti
1 = ada tapi belum lengkap
0 = belum ada
```

Phase 0 lulus jika:

```txt
critical item semua = 2
total score minimal 85%
```

Jika belum:

```txt
FAIL atau CONDITIONAL_FAIL
```

Jika cukup tapi masih ada minor gap:

```txt
CONDITIONAL_PASS
```

## Cara Menjalankan Phase 1

Phase 1 hanya boleh dimulai jika Phase 0 `PASS` atau `CONDITIONAL_PASS`.

Tujuan Phase 1: Telegram menjadi controller ringan.

### Command minimal

```txt
/status
/task
/decide
/brief
/risk
```

### Behavior yang benar

```txt
/status → baca HERMES_DASHBOARD.md / ACTIVE_STATE.md
/task → update TASK_LEDGER.md
/decide → update FINAL_DECISIONS.md
/brief → generate agent brief dari memory Phase 0
/risk → baca RISK_REGISTER.md
```

### Tidak boleh

```txt
Telegram membuat keputusan otomatis
Telegram auto-approve high-risk action
Telegram mengubah final decision tanpa /decide eksplisit
```

### Phase 1 lulus jika

```txt
- semua command utama berjalan
- command menulis ke dokumen yang benar
- audit trail tercatat
- high-risk tetap butuh approval manusia
```

## Cara Menjalankan Phase 2

Phase 2 hanya boleh dimulai jika Phase 1 `PASS`.

Tujuan Phase 2: mulai event-driven secara minimal.

### Runtime minimal

```txt
events table
canonical_states table
simple projector
state_version
last_event_sequence
projection_status
```

### Event awal

```txt
TASK_CREATED
TASK_UPDATED
PM_DECISION_RECORDED
RISK_REGISTERED
AGENT_RUN_FINISHED
APPROVAL_REQUESTED
APPROVAL_APPROVED
APPROVAL_REJECTED
```

### Canonical State awal

```txt
active_tasks
active_decisions
active_risks
pending_approvals
projection_status
last_event_sequence
state_version
```

### Phase 2 lulus jika

```txt
- event penting masuk append-only event store
- canonical state bisa direbuild dari events
- projector punya status caught_up/lagging/failed
- degraded mode aktif saat lag
- status command membaca canonical state
```

## Perintah Praktis Untuk User

### Untuk mulai Phase 0 sekarang

Berikan ke agent:

```txt
Isi PROJECT_DATA_INTAKE.md Batch 0-1 berdasarkan data berikut: [tempel data proyek]
Lalu update PROJECT_CONTEXT.md, ACTIVE_STATE.md, FINAL_DECISIONS.md, TASK_LEDGER.md, RISK_REGISTER.md.
Jangan masuk Phase 1.
```

### Untuk mulai inventory 1k+ MD

Berikan ke agent:

```txt
Folder 1k+ MD ada di: [path]
Mode: inventory_only
Exclude: [folder]
Jangan canonicalize, jangan RAG, jangan membuat final decision.
Output: BULK_MD_INVENTORY.md
```

### Untuk menjalankan gate check

Berikan ke agent:

```txt
Audit Phase 0 menggunakan PHASE_GATE_CHECKLIST.md.
Berikan verdict PASS/CONDITIONAL_PASS/FAIL/BLOCKED dengan evidence file.
Jangan naik Phase 1 sebelum saya approve.
```

## Current Next Action

Yang harus dilakukan sekarang:

```txt
1. T-016 batch 1000 metadata-only sudah pass.
2. Gunakan Raw-to-Clean Validation Layer sebelum clean summary dipromosikan.
3. Registry split draft sudah dibuat di `projects/my-monorepo/registry_split/`; validasi stock/RBAC/payment sebelum retrieval expansion.
4. Jalankan Telegram assistant tetap sebagai PM cockpit development-mode.
5. Jangan raw 1k RAG, Postgre raw import, atau stock cutover.
```

## Raw-to-Clean Validation Layer

Lokasi:

```txt
projects/my-monorepo/md_validation/
```

Fungsi:

```txt
Raw/evidence docs → clean candidate → validation report → processed reference candidate.
```

Aturan:

```txt
- Clean summary tidak boleh mengalahkan PM decision, ADR/final contracts, `hermes-mapping/mapping` authority/conflict control layer, atau verified code reality.
- High-risk domain wajib PM review.
- Conflict masuk CONFLICT_MATRIX atau PM_DECISION_QUEUE.
```

## Framework Bridge

Lokasi:

```txt
projects/my-monorepo/HERMES_MAPPING_FRAMEWORK_BRIDGE.md
```

Prinsip:

```txt
hermes-mapping/mapping = active control layer untuk authority, retrieval, conflict, dan action classification.
hermes-mapping/framework = governance framework.
Legacy/raw MD = source material only, lewat allowlist dan authority rules.
```

## Executor Timeline

```txt
Read-only Telegram = active trial
Dry-run/report executor = allowed in development-mode
Docs/mapping update = allowed with audit trail
Patch/code executor = later, approval required
High-risk executor = blocked
```

Tetap blocked:

```txt
- raw RAG indexing
- Postgre raw canonical import
- stock cutover
- payment/RBAC/tenant-isolation execution
- production deploy
- autonomous execution
```
