# Final Decisions

Keputusan di dokumen ini adalah authority operasional tertinggi setelah keputusan langsung PM/Admin terbaru.

## Decision Format

```txt
ID:
Date:
Decider:
Status: active | superseded | revoked
Scope:
Decision:
Reason:
Constraints:
Review trigger:
```

## Active Decisions

### DEC-001 — Hermes dikembangkan bertahap sesuai phase

```txt
Date: 2026-06-04
Decider: PM/User
Status: active
Scope: Hermes development flow
Decision: Hermes wajib dikembangkan berurutan dari Phase 0, lalu Phase 1, lalu Phase 2, sebelum masuk Phase 3+.
Reason: Mencegah agent berkembang tidak sesuai architecture pack dan mencegah fitur otomatis berjalan tanpa source of truth.
Constraints: CNS, Risk Brain otomatis, Action Brain, dan auto-patch tidak boleh dianggap aktif sebelum gate Phase 0-2 lulus.
Review trigger: Phase 0 gate lulus atau ada keputusan PM/Admin baru.
```

### DEC-002 — Root markdown memory menjadi source of truth Phase 0

```txt
Date: 2026-06-04
Decider: PM/User
Status: active
Scope: Phase 0 operations
Decision: Selama Phase 0, file markdown di root menjadi operational memory untuk agent.
Reason: Architecture pack masih berupa rancangan/stub, sedangkan agent butuh acuan berjalan.
Constraints: Architecture docs tetap menjadi blueprint, tapi status operasional mengikuti root memory.
Review trigger: Event Store dan Canonical State Phase 2 sudah aktif.
```

### DEC-003 — Semua high-risk action wajib approval manusia

```txt
Date: 2026-06-04
Decider: PM/User
Status: active
Scope: Agent autonomy
Decision: Agent tidak boleh melakukan high-risk action tanpa approval eksplisit.
Reason: Mencegah perubahan code/data/deployment/architecture yang merusak proyek besar.
Constraints: Agent boleh membuat draft, checklist, risk report, dan brief.
Review trigger: Policy engine dan approval gate formal sudah aktif.
```

### DEC-004 — Hermes berjalan dalam development-mode terkontrol

```txt
Date: 2026-06-05
Decider: PM/User
Status: active
Scope: Hermes execution readiness and project interpretation
Decision: Hermes boleh melanjutkan Phase 1 dry-run / limited runtime trial dalam development-mode, selama tidak dianggap production-grade dan tidak melakukan autonomous high-risk execution.
Reason: Project masih development; beberapa hal seperti Telegram config, stock cutover, C-009 TTL alignment, dan C-011 doc update boleh dicatat sebagai follow-up aman, bukan blocker total untuk eksperimen terkontrol.
Constraints: Raw RAG semua MD tetap dilarang; stock final cutover tetap butuh divergence report; production Telegram tetap butuh token/chat permission/audit config; PM decisions/follow-up harus tercatat.
Review trigger: Sebelum production runtime, raw RAG, Postgre canonical import, atau final stock cutover.
```

### DEC-005 — Hermes menggunakan Agent Pool, bukan fixed 3-agent limit

```txt
Date: 2026-06-06
Decider: PM/User
Status: active
Scope: Hermes multi-agent orchestration and agent control layer
Decision: Hermes harus mendukung Agent Pool / N-agent architecture. Agent-1, agent-2, dan agent-3 hanya dianggap default starting formation, bukan batas permanen. Setiap agent adalah worker identity, sedangkan fungsi kerja ditentukan oleh role assignment seperti Architect, Planner, Executor, Reviewer, QA, Risk, Docs, atau PM Gate.
Reason: PM/User tidak ingin terus melakukan briefing manual satu per satu ke banyak agent. Hermes harus berfungsi sebagai conductor yang membuat brief, membagi scope, mengatur handoff, mencegah collision, dan mengeskalasi keputusan high-risk ke PM.
Constraints:
- Hermes tidak boleh melakukan autonomous high-risk execution.
- Role switching untuk high-risk work wajib PM approval.
- Parallel active agents harus dikontrol oleh task ledger dan work locks.
- Agent pool boleh berisi lebih dari 3 agent, tetapi active execution harus phase-gated.
- Agent output tidak boleh mengalahkan FINAL_DECISIONS, AUTHORITY_ORDER, CONFLICT_MATRIX, atau PM decision terbaru.
- Raw RAG, Postgre raw canonical import, auto-fix, stock cutover, deploy, migration, dan production action tetap blocked sampai gate resmi.
Review trigger: Sebelum Phase 4 controlled executor, sebelum Phase 5 autonomous orchestration, atau ketika Hermes mulai mengatur lebih dari 3 active agents.
```

### DEC-006 — P-002 Raw RAG approved with conditions

```txt
Date: 2026-06-06
Decider: PM/User
Status: active
Scope: Phase 4 limited raw RAG / metadata-anchored retrieval
Decision: PM approves P-002 raw RAG with strict conditions. Raw content indexing, vector embedding, and Postgre raw import may begin under filter constraints defined by Batch C+D authority extraction and L4 evidence ladder.
Reason: Batch A (inventory), Batch B (safety), Batch C (authority extraction), and Batch D (clustering) all passed. L4 evidence ladder complete (10 runtime samples, 8 clean summaries). System is ready for controlled raw RAG with authority-tier filter.
Constraints:
  - Authority tier filter: minimum tier 3. Tier 1-2 (PM contracts, architecture) must always be loaded as companion context.
  - Tier 6 (agent output, 800 files) excluded from retrieval by default.
  - 633 restricted files blocked from vector embedding.
  - Clean summaries serve as primary retrieval context; raw content serves as supporting evidence only.
  - Vector embedding must use local/test environment only (hermes_dev).
  - No production deploy of vector store without separate PM approval.
  - P-001 (Bulk MD ingestion protocol) remains active gate for any new batch.
  - P-003 (Autonomous action/auto-fix) remains BLOCKED.
  - P-009 (Stock cutover) remains BLOCKED.
  - Phase 4 runtime tetap NOT_ENABLED sampai PM kirim command eksplisit.
Review trigger: After first 100 files embedded, after any retrieval accuracy degradation, before production deployment.
```

### DEC-007 — Cashier = isolated terminal, bukan sub-route dashboard

```txt
Date: 2026-06-23
Decider: PM/User
Status: active
Scope: SmartPOS cashier architecture (all modules: restaurant, retail, laundry)
Decision: Cashier adalah isolated fullscreen terminal. Bukan sub-route dashboard.
  - Cashier buka shift → masuk terminal → full screen POS, tidak kemana-mana
  - Adjustment (void, refund, reprint) = modal/drawer di dalam terminal, bukan navigate
  - Owner/admin TIDAK masuk cashier terminal — mereka pakai monitoring view dari dashboard
  - JWT sama (bukan auth flow terpisah), beda entry point + tampilan
  - Restaurant first — retail/laundry = template adjustment later

Reason: Secara bisnis, cashier = operator yang fokus di satu layar. Sidebar/topbar/dashboard
  chrome mengganggu kecepatan operasional. Owner/admin perlu monitoring overview, bukan
  masuk ke terminal kasir individual.

Constraints:
  - (counter) route group = fullscreen workspace, no DashboardLayout chrome
  - PageContextGate wajib di (counter) layout → resolve tenant+branch sebelum gate
  - ModuleSessionGate dengan disableMonitoringView=true → owner/admin bypass monitoring,
    langsung ke session picker/terminal (bukan OwnerSessionOverview)
  - skipSessionQuery harus respect disableMonitoringView flag:
    (isMonitoringRole && !disableMonitoringView) || !branchId
  - pos.cashier page context entry: businessTypes filter harus match tenant type
    (KNOWN GAP: saat ini pos.cashier = ["retail","mixed"], restaurant tenant ter-filter out.
     Fix: tambah pos.restaurant.cashier entry atau ubah businessTypes saat restaurant cashier ready)
  - Cashier-v2 = template untuk semua cashier module, perbedaan hanya di fitur adjustment
  - KDS tetap terpisah (softMode, read-only, no session required)

Review trigger: Ketika retail/laundry cashier mulai diimplementasi, atau ketika cashier
  auth flow berubah (PIN-based, session-based).
```

### DEC-008 — Shared gate tanpa formal boundary contract, pakai pitfall documentation

```txt
Date: 2026-06-23
Decider: PM/User
Status: active
Scope: SmartPOS shared infrastructure governance (ModuleSessionGate, PageContextGate)
Decision: Shared gate components tidak perlu formal boundary contract document.
  Cukup pitfall documentation di skill references. RBAC complex → rembetan wajar.

Reason: Formal contract = over-engineering untuk solo dev scope. Pitfall di skill
  reference sudah cukup mencegah regresi. Kalau rembetan terjadi, itu signal bahwa
  shared component memang kompleks — bukan signal bahwa contract kurang.

Constraints:
  - Setiap bug fix di shared gate → update skill reference pitfall section
  - Jangan bikin "contract document" terpisah — cukup code comment + skill reference
  - Kalau cascade > 3 files, pause dan tanya PM: "ini permanent pattern atau experiment?"
  - Restaurant first — jangan generalize untuk retail/laundry sebelum restaurant stable

Review trigger: Ketika ada bug cascade ke-4 yang melibatkan gate yang sama.
```

## Hermes Architecture Identity

```txt
Hermes is an Agent Pool Conductor.
- 3 agents (Agent-1, Agent-2, Agent-3) = default starting formation only.
- N-agent support = allowed architecturally.
- Role assignment determines function, not agent identity.
- Autonomous execution = still blocked.
- High-risk actions = still require PM approval.
```

## Hermes Architecture Identity
