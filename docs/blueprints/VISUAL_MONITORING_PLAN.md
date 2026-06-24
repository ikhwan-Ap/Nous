# Visual Monitoring Plan

Dokumen ini mengatur cara memantau Hermes secara visual tanpa langsung membangun dashboard kompleks.

## Goal

User harus bisa melihat:

```txt
- Hermes sedang di phase apa
- task apa yang aktif
- risiko apa yang tinggi
- agent mana mengerjakan apa
- data mana verified/unverified
- keputusan mana final
- perubahan proyek apa yang sedang terjadi
```

## Visual Monitoring Stages

### Stage 0 — Markdown Dashboard

Status: recommended sekarang.

Bentuk:

```txt
HERMES_DASHBOARD.md
```

Isi:

```txt
- current phase
- active mode
- active tasks
- active risks
- pending approvals
- active agents
- recent changes
- data intake status
- phase gate status
```

Kelebihan:

```txt
- cepat dibuat
- aman
- tidak butuh runtime
- cocok Phase 0
```

### Stage 1 — Telegram Status

Status: setelah Phase 0 gate cukup.

Command:

```txt
/status
/risks
/tasks
/agents
/changes
```

Kelebihan:

```txt
- mudah dipantau harian
- tidak perlu dashboard web dulu
```

### Stage 2 — Local Web Dashboard

Status: setelah Phase 1 stabil.

View:

```txt
- task board
- risk board
- agent runs
- decision log
- data intake table
- phase gate checklist
```

### Stage 3 — Event-Based Dashboard

Status: setelah Phase 2 aktif.

Data source:

```txt
Event Store + Canonical State
```

View:

```txt
- real-time event stream
- projection status
- agent score
- risk trend
- approval queue
```

## Recommended Now

Buat `HERMES_DASHBOARD.md` sebagai dashboard manual Phase 0.

Jangan langsung buat web dashboard sebelum:

```txt
- task ledger stabil
- risk register stabil
- multi-agent registry aktif
- data intake protocol aktif
```

## Dashboard Sections

```txt
1. Current Mode
2. Phase Gate Status
3. Active Tasks
4. Active Risks
5. Pending Approvals
6. Active Agents
7. Recent Agent Runs
8. Data Intake Status
9. Recent Changes
10. Next Required Decision
```

## Visual Risk Indicators

Gunakan label teks:

```txt
GREEN: aman/stabil
YELLOW: perlu perhatian
RED: high-risk/blocker
GRAY: belum aktif
```

## When To Build Visual Runtime

Visual runtime dibutuhkan jika:

```txt
- agent lebih dari 3
- task aktif lebih dari 10
- risk aktif lebih dari 10
- data intake batch lebih dari 5
- user perlu cek status harian
- Telegram tidak cukup
```

## Minimum Useful Dashboard

Dashboard paling awal cukup menjawab:

```txt
Apakah Hermes aman dilanjutkan ke step berikutnya?
Jika tidak, blocker-nya apa?
Agent mana yang perlu diaudit?
Data apa yang belum verified?
```
