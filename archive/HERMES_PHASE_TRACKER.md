# Hermes Phase Tracker

Dokumen ini menjadi acuan operasional agar pengembangan Hermes tetap berjalan sesuai phase, tidak lompat ke fitur besar sebelum fondasi siap.

## Status Singkat

| Area | Status | Catatan |
|---|---|---|
| Architecture pack | Berjalan | Dokumen arsitektur v3.5 sudah tersedia di `architecture/` |
| Phase 0 Markdown memory | Conditional pass | Root/project memory + governance aktif |
| Phase 1 Telegram controller | Ready for limited use | grammY/Zod/Fuse/XState assistant operational |
| Phase 2 Event Store + Canonical State | Phase 2C expanded + MarkItDown PASS | 10-topic retrieval/headroom PASS; raw canonical import blocked |
| Phase 3 Baseline Sample | Complete (not fully verified) | Phase 3A/3B/3C all sample-based PASS; visual smoke deferred |
| Phase 4 Risk Policy Matrix | APPROVED_WITH_CONDITIONS | `PHASE_4_RISK_POLICY_MATRIX_DRAFT.md` approved by PM 2026-06-06 |
| Phase 4 Runtime (Risk Brain + Policy Engine) | NOT_ENABLED | Read-only only; autonomous execution/action/fix blocked |
| Phase 5 Autonomous Orchestration | LOCKED | Belum boleh sampai Phase 4 runtime aman |
| Agent governance | N-agent pool active (DEC-005) | `AGENT_RULES.md`, `AGENT_AUDIT_LEDGER.md`, `BMAD compat layer` |

## Prinsip Pengembangan

Hermes harus berkembang berurutan:

```txt
Phase 0 — Markdown memory
→ Phase 1 — Telegram controller
→ Phase 2 — Event Store + Canonical State
→ Phase 3+ — Noise Filter, Actual Brain, Risk Brain, CNS, Action Queue
```

Tidak boleh membangun CNS penuh, Risk Brain otomatis, Action Brain, auto-patch, atau policy engine sebelum Phase 0-2 punya sumber kebenaran yang stabil.

## Phase 0 — Markdown Hermes

Tujuan: agent tidak amnesia dan tidak bergerak tanpa konteks proyek.

### Harus Ada

| File | Status | Fungsi |
|---|---|---|
| `PROJECT_CONTEXT.md` | Dibuat | Identitas proyek, tujuan, scope, stack, batasan |
| `ACTIVE_STATE.md` | Dibuat | Kondisi proyek saat ini, mode, sprint, fokus aktif |
| `FINAL_DECISIONS.md` | Dibuat | Keputusan final PM/Admin yang menjadi authority tertinggi |
| `TASK_LEDGER.md` | Dibuat | Task aktif, status, owner, risiko, bukti |
| `RISK_REGISTER.md` | Dibuat | Risiko aktif dan mitigasi |
| `AGENT_RULES.md` | Dibuat | Aturan kerja agent, approval, forbidden scope |
| `MULTI_AGENT_REGISTRY.md` | Dibuat | Registry role/scope untuk 3+ agent |
| `PROJECT_CHANGE_CONTROL.md` | Dibuat | Protokol jika proyek berubah |
| `PROJECT_DATA_INTAKE.md` | Dibuat | Urutan aman memasukkan data proyek besar |
| `HERMES_DASHBOARD.md` | Dibuat | Visual monitoring markdown Phase 0 |
| `PHASE_GATE_CHECKLIST.md` | Dibuat | Checklist objektif untuk menentukan lulus/tidak lulus phase |

### Gate Kelulusan Phase 0

Phase 0 dianggap siap jika:

- semua file markdown di atas sudah ada;
- minimal ada 1 keputusan final aktif di `FINAL_DECISIONS.md`;
- minimal ada task ledger dengan status dan prioritas;
- risk register memuat critical modules dan high-risk actions;
- agent brief bisa dibuat dari file-file tersebut tanpa membaca seluruh architecture pack;
- multi-agent registry sudah berisi role nyata agent;
- data intake Batch 0-1 sudah diisi;
- dashboard markdown bisa menunjukkan phase, task, risk, approval, agent, dan data status;
- change-control dipakai saat proyek berubah.

## Phase 1 — Telegram Controller

Tujuan: Telegram menjadi controller ringan untuk membaca/menulis memory, bukan brain utama.

### Boleh Dibangun

- `/status` membaca `ACTIVE_STATE.md`, `TASK_LEDGER.md`, `RISK_REGISTER.md`;
- `/task` menambah entry ke `TASK_LEDGER.md`;
- `/decide` menambah entry ke `FINAL_DECISIONS.md`;
- `/brief` membuat agent brief dari Phase 0 memory dan business flow briefs;
- `/source` menunjukkan authority/conflict source per topic;
- `/risk` membaca risk register dan rule awal secara manual/semi-manual.

### Tidak Boleh Dulu

- membuat keputusan otomatis tanpa decision log;
- auto-modify code;
- auto-approve high-risk action;
- mengubah policy atau final decision tanpa command eksplisit.

### Gate Kelulusan Phase 1

Phase 1 dianggap siap jika:

- semua command utama bisa membaca/menulis memory yang benar;
- setiap `/decide` tercatat dengan timestamp, owner, scope, dan status;
- `/brief` menghasilkan allowed scope, forbidden scope, risk, dan verification checklist;
- ada audit trail minimal untuk task/decision/risk.

## Phase 2 — Event Store + Canonical State

Tujuan: mulai mengubah markdown/task/decision/risk menjadi event dan canonical state.

### Boleh Dibangun

- desain tabel `events` append-only;
- desain tabel metadata registry: `document_metadata`, `authority_edges`, `conflict_refs`, `retrieval_allowlist`;
- event untuk `TASK_CREATED`, `PM_DECISION_RECORDED`, `RISK_REGISTERED`, `AGENT_RUN_FINISHED`;
- projector sederhana;
- canonical state berisi active tasks, active decisions, active risks, pending approvals;
- projection lag tracking.

### Tidak Boleh Dulu

- analyzer otomatis kompleks;
- raw 1k MD RAG retrieval;
- Postgre canonical import dari raw MD;
- CNS sebagai pengambil keputusan final;
- Risk Brain yang langsung membuat action;
- feedback yang langsung mengubah policy.

### Gate Kelulusan Phase 2

Phase 2 dianggap siap jika:

- setiap perubahan penting masuk event store;
- canonical state bisa direbuild dari events;
- projection status bisa `caught_up`, `lagging`, atau `failed`;
- command/status membaca canonical state, bukan raw event langsung;
- degraded mode aktif saat projection lag tinggi.

## Phase 3+ — Setelah Fondasi Stabil

Phase berikutnya baru boleh mulai jika Phase 0-2 lulus gate.

| Phase | Fokus | Syarat Masuk |
|---|---|---|
| Phase 3 | Noise Filter + Actual Brain | Event store dan canonical state stabil |
| Phase 4 | Risk Brain + Policy Engine | Risk register dan critical modules sudah matang |
| Phase 5 | CNS + Action Queue | CNS bisa membaca canonical state yang caught up |
| Phase 6 | Hot Projection / Incident Mode | Normal projection stabil |
| Phase 7 | Feedback Governance | Agent run dan audit log konsisten |
| Phase 8 | Multi-project Hermes | Satu proyek sudah stabil production-grade |

## Guardrail Agent

Setiap agent yang bekerja pada Hermes wajib mengikuti aturan ini:

1. Baca `HERMES_PHASE_TRACKER.md` sebelum membuat perubahan.
2. Jangan membangun fitur di phase lebih tinggi jika gate phase sebelumnya belum lulus.
3. Jika ada konflik, ikuti authority order:
   - PM/Admin decision terbaru;
   - `FINAL_DECISIONS.md` aktif;
   - kode aktual + test + approved task;
   - canonical state;
   - architecture docs;
   - output agent yang belum diverifikasi.
4. High-risk action wajib approval manusia.
5. Agent boleh membuat draft, checklist, risk report, dan brief.
6. Agent tidak boleh auto-merge, deploy, migrate production DB, atau mengubah final decision.
7. Jika dokumen dan kode berbeda tanpa keputusan final, tandai sebagai `AMBIGUOUS_DRIFT`, jangan langsung mengubah arsitektur.

## Roadmap Praktis Terdekat

### Langkah 1 — Aktifkan Phase 0

Buat dan isi:

```txt
PROJECT_CONTEXT.md
ACTIVE_STATE.md
FINAL_DECISIONS.md
TASK_LEDGER.md
RISK_REGISTER.md
AGENT_RULES.md
```

### Langkah 2 — Buat Agent Brief Generator Manual

Gunakan template `architecture/templates/AGENT_BRIEF_TEMPLATE.md` untuk menghasilkan brief dari Phase 0 memory.

### Langkah 3 — Sambungkan Telegram Minimal

Gunakan stub Telegram hanya untuk command inti:

```txt
/status
/task
/decide
/brief
/risk
```

### Langkah 4 — Mulai Event Store Ringan

Mulai dari event penting saja:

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

### Langkah 5 — Projector Sederhana

Canonical state awal cukup berisi:

```txt
active_tasks
active_decisions
active_risks
pending_approvals
projection_status
last_event_sequence
state_version
```

## Definisi Aman Untuk Berkembang

Hermes dianggap berkembang dengan benar jika setiap peningkatan fitur selalu menjawab:

```txt
1. Evidence-nya dari mana?
2. Masuk event atau markdown memory mana?
3. Siapa authority tertingginya?
4. Apakah butuh approval?
5. Apakah phase sebelumnya sudah lulus gate?
6. Apa rollback/manual fallback-nya?
```

Jika salah satu jawaban belum jelas, fitur tersebut belum boleh dinaikkan ke phase berikutnya.
