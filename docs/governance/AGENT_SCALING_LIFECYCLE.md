# Agent Scaling Lifecycle

Dokumen ini mengatur bagaimana Hermes berkembang dari 1 agent menjadi multi-agent tanpa memaksa 3 agent sejak awal.

## Core Principle

Hermes dimulai dari satu agent utama.

Agent tambahan hanya ditambahkan jika ada kebutuhan nyata, bukan karena desain awal memaksa banyak agent.

```txt
1 agent → 1 agent + reviewer ringan → 2 agents → 3+ agents → orchestrated multi-agent
```

## Scaling Stages

### Stage A — Single Agent

Status awal yang benar.

```txt
Primary agent bekerja sebagai planner/executor terbatas.
PM/User menjadi reviewer final.
```

Boleh:

```txt
- membaca memory
- membuat plan
- membuat checklist
- membuat draft
- update ledger/risk/audit
```

Tidak boleh:

```txt
- high-risk action tanpa approval
- mengubah final decision sendiri
- menganggap dirinya CNS
```

### Stage B — Single Agent + Audit Mode

Satu agent tetap utama, tapi output wajib masuk audit ledger.

Dipakai saat:

```txt
- data proyek mulai masuk
- 1k+ MD mulai di-inventory
- task mulai high-risk
```

### Stage C — Add Reviewer Agent

Agent kedua boleh ditambahkan jika:

```txt
- task high-risk meningkat
- output agent utama perlu audit independen
- bulk MD classification perlu review
- agent utama mulai terlalu luas scope-nya
```

Flow:

```txt
Primary Agent → Reviewer Agent → PM/User
```

### Stage D — Add Specialist Agent

Agent ketiga/specialist boleh ditambahkan jika ada domain khusus:

```txt
- architecture
- data governance
- security
- database
- frontend/backend specialist
- large document summarizer
```

Flow:

```txt
Planner/Primary → Specialist → Reviewer → PM/User
```

### Stage E — Orchestrated Multi-Agent

Baru boleh setelah Phase 2+ matang.

Butuh:

```txt
- event store
- agent run records
- canonical state
- conflict tracking
- scorecard
- approval queue
```

## When To Add Another Agent

Tambah agent hanya jika minimal satu benar:

```txt
1. Ada kebutuhan review independen.
2. Ada domain specialist yang agent utama tidak cocok.
3. Ada volume data besar yang perlu summarizer.
4. Ada konflik/risiko tinggi yang butuh auditor.
5. Ada task paralel yang tidak saling menyentuh scope.
```

## When Not To Add Another Agent

Jangan tambah agent jika:

```txt
- task masih bisa dikerjakan satu agent
- scope belum jelas
- data belum classified
- role agent belum jelas
- reviewer/audit belum siap
- hanya ingin terlihat lebih canggih
```

## Phase 0 Agent Requirement

Phase 0 hanya wajib punya:

```txt
1 active primary agent
clear role
allowed scope
forbidden scope
audit requirement
```

Phase 0 tidak wajib punya 3 agent.

## Agent Registry Rule

`MULTI_AGENT_REGISTRY.md` harus berisi minimal A-001.

A-002 dan A-003 boleh berstatus:

```txt
not_active
planned_if_needed
```

## Scaling Gate

Sebelum menambah agent:

```txt
1. Apa alasan menambah agent?
2. Role apa yang kurang?
3. Scope agent baru apa?
4. Siapa reviewer-nya?
5. Apa risiko konfliknya?
6. Bagaimana outputnya diaudit?
```

Jika belum jelas, jangan tambah agent.
