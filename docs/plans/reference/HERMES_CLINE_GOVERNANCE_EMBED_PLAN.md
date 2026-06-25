# Plan: Hermes Governance Embed ke Cline (Hermes-Nous Conductor)

**Author**: opencode (Hermes agent research + PM advisory)
**Date**: 2026-06-24
**Status**: NOT STARTED / SUPERSEDED FOR NOW — MCP bridge + `.clinerules` alignment is current path
**Verdict**: needs_pm_review (plan only — execution requires PM approve)

---

## 1. Tujuan Akhir

## Reconciliation 2026-06-25

Not achieved as written:

- `cline-config/` does not exist in this repo.
- no embedded Cline governance runtime has been installed.
- current working path is MCP bridge + `.clinerules` guidance in target workspace.

Decision needed:

- keep this as future Cline-embedded blueprint, or archive as superseded by MCP bridge/executor_pool lane.

---

**Cline jadi editor agent utama PM** dengan governance layer Hermes embedded di dalamnya.
LLM default = `Hermes-Nous` combo via 9router (combo alias yang resolve ke parallel pool).
Governance = signal detection, composer chain, action_gate, mission_boundary, evidence, skill MD.

Bukan diskusi lagi. Ini **blueprint eksekusi.**

---

## 2. Final Architecture (LOCKED)

```
┌──────────────────────────────────────────────────────────────────┐
│                        PM (Chat Surface)                         │
│                              │                                   │
│                              ▼                                   │
│                  ┌───────────────────────┐                       │
│                  │   CLINE (Editor UI)   │                       │
│                  │   Default: Hermes-Nous│                       │
│                  └───────────┬───────────┘                       │
│                              │                                   │
│                              ▼                                   │
│  ┌────────────────────────────────────────────────────────────┐  │
│  │         EMBEDDED HERMES GOVERNANCE (Cline Runtime)         │  │
│  │                                                            │  │
│  │  • cline-SKILL.md (compressed 654 lines → ~150 lines)    │  │
│  │  • Signal detector (LIGHT/MEDIUM/HEAVY/CRITICAL)          │  │
│  │  • Context budget (8K/32K/128K)                           │  │
│  │  • Composer orchestrator (parallel + sequential)          │  │
│  │  • Token deprecation (artifact_only >30K, summarize >12K) │  │
│  │  • Evidence registry (local + write to PostgreSQL)        │  │
│  └────────────────────────┬───────────────────────────────────┘  │
│                            │                                      │
│                            ▼                                      │
│       ┌────────────────────────────────────────┐                  │
│       │    9router LOCAL  (localhost:20128)    │                  │
│       │    Combo: Hermes-Nous                  │                  │
│       │    Pool: parallel.roles (architect,    │                  │
│       │    planner, reviewer, audit, qa, judge)│                  │
│       └────────────────────┬───────────────────┘                  │
│                            │                                      │
│                            ▼                                      │
│                  ┌───────────────────────┐                       │
│                  │   LLM Provider Pool   │                       │
│                  │  (Groq, OCG, Anthropic│                       │
│                  │   OpenAI, KMC, AL,    │                       │
│                  │   Xiaomi, etc)        │                       │
│                  └───────────────────────┘                       │
│                                                                    │
│   Sidecar (tetap jalan untuk fallback + Telegram legacy):         │
│   • hermes-mcp-server.ts (untuk Telegram Nous, CLI tool)         │
│   • hermes-v2-server:8731 (untuk HTTP bridge kalau Cline down)   │
└──────────────────────────────────────────────────────────────────┘
```

---

## 3. LLM Conductor: Hermes-Nous Combo

### Apa itu Hermes-Nous?
- Combo alias di 9router (`HERMES_DASHBOARD.md` & audit logs: `"model":"Hermes-Nous"`)
- Resolve ke parallel pool: `config/hermes-llm.json → parallel.roles`
- Mode: `pool` + `strategy: provider_spread_first`
- Berisi 11+ models, role-based selection otomatis

### Conductor = Hermes-Nous, bukan model tunggal
Alasan:
- Conducting butuh **multi-perspective reasoning** (architect + planner + reviewer paralel)
- Single model = single perspective = blind spot
- Combo = diverse model pool = lebih robust

### Configuration path:
```
Cline API config
    → model: "Hermes-Nous"
    → baseUrl: http://localhost:20128/v1
    → apiKey: sk-hermes-local (HERMES_9ROUTER_LOCAL_KEY)
    → routing: 9router handles combo resolution
```

---

## 4. File yang Akan Dibuat / Diedit

### 4.1 NEW: `cline-config/` (folder baru di workspace)

```
D:/App/laragon/www/JS-Project/hermes/cline-config/
├── README.md                          # Quickstart untuk PM
├── cline-settings.json                # Cline global config
├── cline-mcp.json                     # MCP servers config (hermes-governance fallback)
├── skills/
│   ├── hermes-governance/
│   │   ├── SKILL.md                   # Compressed version (150 lines)
│   │   ├── rules.json                 # Governance rules (action_gate, signal tier)
│   │   ├── model-pool.json            # 11-role model mapping
│   │   └── references/
│   │       ├── smartpos-task-queries.md
│   │       ├── rbac-task-hierarchy.md
│   │       └── governance-token-budget.md
│   └── hermes-composer/
│       ├── SKILL.md                   # Composer patterns
│       └── parallel-roles.json
└── tests/
    ├── cline-config.test.json         # Sanity check
    └── smoke-questions.md             # 10 pertanyaan uji governance
```

### 4.2 NEW: `docs/plans/HERMES_CLINE_GOVERNANCE_MAPPING.md`

Dokumen korelasi: aturan governance Hermes ↔ Cline behavior. Contoh:

| Governance Rule (AGENTS.md) | Cline Behavior |
|---|---|
| Rule 0 — Signal routing | Cline panggil `signal-detector` sebelum setiap tool call |
| Rule 1 — classify_project_context | Cline system prompt include classifier snippet |
| Rule 2 — action_gate | Cline refuse high-risk actions sebelum execute |
| Rule 3 — task status | Cline panggil `task_index()` MCP tool |
| Rule 5 — posture_footer | Cline append footer di setiap response |
| Rule 6 — safety gate | Cline pre-check setiap file edit |
| Rule 7 — evidence preference | Cline prefer `governance_memory_search` over random tool |
| Rule 8 — composer chain | Cline route heavy question ke composer pool |
| Rule 9 — chat event capture | Cline call `record_answer_learning` untuk event penting |

### 4.3 EDIT: `architecture/scripts/hermes/lib/external-worker.ts`

Tambah Cline sebagai external worker (sudah ada di plan lain — `HERMES_CLINE_EXTERNAL_WORKER_INTEGRATION_PLAN.md`). Bagian ini reuse, bukan duplikat.

### 4.4 EDIT: `runtime-config/skills/hermes-governance/`

Tidak diedit langsung. Cline pakai versi compressed di `cline-config/skills/hermes-governance/`. Versi lengkap tetap untuk opencode + Telegram legacy.

---

## 5. Implementation Phases

### Phase 1: Foundation (read-only, zero risk)
**Goal**: Setup structure, no execution changes

1. Buat folder `cline-config/` dengan struktur di Section 4.1
2. Generate `cline-settings.json` template (placeholder, belum dipakai)
3. Generate `cline-mcp.json` pointing ke `hermes-governance` MCP server
4. Write `README.md` quickstart

**Acceptance**: Folder + 4 files ada, valid JSON

### Phase 2: SKILL.md Compress
**Goal**: Buat governance rules yang Cline-friendly

1. Extract 654 lines SKILL.md → compress jadi 150 lines
2. Focus: hard rules (1-9) + signal detection + composer pool mapping
3. Drop: workflow tips, MCP fallback details (Cline native tools cover)
4. Save as `cline-config/skills/hermes-governance/SKILL.md`

**Acceptance**: 150-line file, semua hard rules ada, semantic sama dengan original

### Phase 3: Model Pool Config
**Goal**: Map Hermes roles → Cline model config

1. Copy 11-role mapping dari `config/hermes-llm.json → parallel.roles`
2. Save as `cline-config/skills/hermes-governance/model-pool.json`
3. Tambah `conductor: "Hermes-Nous"` sebagai entry utama
4. Tambah `fallback: ["groq/llama-3.3-70b-versatile", "kmc/minimax-m3"]`

**Acceptance**: model-pool.json valid, semua role covered

### Phase 4: Smoke Test (10 pertanyaan uji)
**Goal**: Validasi Cline + Hermes-Nous combo + governance

10 pertanyaan test:
1. Small talk ("halo") → SIGNAL_LIGHT, no LLM call
2. RBAC question ("apa permission cashier di restaurant?") → MEMORY_HIT
3. Task status ("task aktif apa?") → task_index call
4. Composer heavy ("audit smartpos payment flow") → parallel_composer
5. Action gate ("edit file X") → refuse, request PM approve
6. Codebase reference ("di file mana X?") → repo_search call
7. Skill load ("apa skill governance?") → return SKILL.md content
8. Token compaction ("context over budget") → trigger compact
9. Evidence promote ("simpan evidence ini") → write to disk + PostgreSQL
10. Multi-turn ("lanjutkan diskusi sebelumnya") → cache hit

**Acceptance**: 8/10 lulus (2/10 boleh fail untuk early iteration)

---

## 6. Verification Checklist

### Setup Verification
- [ ] `cline-config/` folder exists dengan struktur benar
- [ ] `cline-settings.json` valid JSON
- [ ] `cline-mcp.json` valid JSON
- [ ] `cline-config/skills/hermes-governance/SKILL.md` exists (compressed)
- [ ] `cline-config/skills/hermes-governance/model-pool.json` valid
- [ ] `docs/plans/HERMES_CLINE_GOVERNANCE_MAPPING.md` exists

### Runtime Verification (eksternal, setelah PM install Cline)
- [ ] `cline --version` works
- [ ] Cline connect ke `http://localhost:20128/v1`
- [ ] 9router return list model + combo alias `Hermes-Nous`
- [ ] Cline load `SKILL.md` dari `cline-config/skills/hermes-governance/`
- [ ] 10 smoke questions pass 8/10 minimum

### Governance Compliance Verification
- [ ] Signal detection berjalan sebelum tool call
- [ ] Context budget enforced (8K/32K/128K)
- [ ] Action gate refuse high-risk actions
- [ ] Evidence registry writes ke PostgreSQL
- [ ] Posture footer di setiap response
- [ ] Token deprecation (artifact_only >30K) bekerja

---

## 7. Out of Scope (Explicit)

- ❌ Editor lain (Cursor, Claude Code, VS Code, Kilo Code) — fokus Cline
- ❌ Multi-editor strategy — bukan urusan plan ini
- ❌ Hermes MCP bridge (Model B) — sudah ada running untuk legacy
- ❌ Replace Telegram Nous — tetap running parallel
- ❌ Custom Cline fork — pakai Cline public release
- ❌ Composer re-implementation — pakai existing `composer-chain.ts` via combo

---

## 8. Risk Controls

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Cline version update break config | Med | Med | Pin Cline version, test sebelum update |
| Hermes-Nous combo resolve ke model mahal | Low | High | Set fallback chain ke model murah |
| 9router rate limit | Med | Low | `parallel.maxActiveBatches: 2` + stagger |
| SKILL.md compression lose critical rule | Med | High | Phase 4 smoke test, audit per rule |
| Cline cannot load custom skill from cline-config/ | Low | High | Check Cline docs, fallback ke MCP if needed |
| Composer timeout di combo mode | Med | Med | Role-level timeout 45s, fallback model |
| Evidence loss on Cline crash | Low | Med | Dual write: local disk + PostgreSQL |

---

## 9. Time Estimate (per phase)

| Phase | Effort | Notes |
|---|---|---|
| Phase 1 — Foundation | 1-2 jam | Pure setup |
| Phase 2 — SKILL.md Compress | 2-3 jam | Read 654 lines, decide apa yang keep |
| Phase 3 — Model Pool | 30 menit | Copy + adjust |
| Phase 4 — Smoke Test | 1-2 jam | Execute 10 pertanyaan |
| **Total** | **5-7 jam** | Single PM session |

---

## 10. Post-Plan Tasks (after PM approve)

1. **Generate `cline-config/` folder** — bisa gua kerjakan langsung
2. **Compress SKILL.md** — extract dari `runtime-config/skills/hermes-governance/SKILL.md`
3. **Validate dengan 9router** — pastikan combo Hermes-Nous resolvable
4. **Document governance mapping** — `HERMES_CLINE_GOVERNANCE_MAPPING.md`
5. **Hand off config ke PM** — PM install Cline + paste config

---

## 11. PM Approval Required

```
PM Decision: APPROVE / REJECT / MODIFY

Approved scope:
- File creation di cline-config/ (no existing code edit)
- SKILL.md compression (derivative work, source attribution kept)
- 9router combo validation (read-only check)
- No Hermes v2 / MCP server code modification
- No Telegram Nous changes
- Phase 1-4 sequential execution

Risk accepted:
- Cline is the primary editor (other editors out of scope)
- Hermes-Nous combo is conductor (free to change later)
- PM installs Cline locally (not automated)

PM Name: ________________
Date: ________________
```

---

## Appendix A: Reference Files (existing, READ-ONLY)

| File | Purpose | Status |
|---|---|---|
| `config/hermes-llm.json` | Source of truth model mapping | stable |
| `runtime-config/skills/hermes-governance/SKILL.md` | Source for compressed version | stable |
| `architecture/scripts/hermes/hermes-mcp-server.ts` | MCP fallback (Telegram legacy) | running |
| `architecture/scripts/hermes/hermes-v2-server.ts` | HTTP API fallback | running |
| `docs/plans/HERMES_CLINE_EXTERNAL_WORKER_INTEGRATION_PLAN.md` | Cline as worker lane (separate plan) | DRAFT |
| `docs/plans/HERMES_V2_ORIGIN_AND_ROADMAP.md` | Hermes roadmap context | approved |

## Appendix B: Key Decisions Locked

| Decision | Choice | Rationale |
|---|---|---|
| Editor focus | Cline only | PM decided |
| Conductor LLM | Hermes-Nous combo | PM decided |
| Governance embed | Model A (full embed) | Best token economics + SKILL.md compliance |
| Other editors | Out of scope | Focus > breadth |
| Hermes v2 / MCP | Sidecar only (legacy) | Don't touch running infra |
| Telegram Nous | Legacy, tetap running | PM still uses |
| Combo conductor vs single model | Combo | Multi-perspective = robust |

---

**END OF PLAN**

Setelah PM approve, eksekusi Phase 1 langsung (read-only setup).
Phase 2-4 sequential, report per phase.
