# Hermes v2 — Architecture Flow (Plain Language)

> Solo dev reference. Explains: what connects where, what stores what, what Graphify does vs PostgreSQL.

---

## The Big Picture (One Diagram)

```
┌─────────────────────────────────────────────────────────────────────────┐
│                         YOU (PM / Developer)                             │
│                                                                         │
│   Telegram  ──┐    Dashboard  ──┐    n8n Webhook  ──┐    Claude/Cline  │
│               │    (Svelte)     │                    │    (MCP client)  │
└───────────────┼─────────────────┼────────────────────┼──────────────────┘
                │                 │                    │         │
                ▼                 ▼                    ▼         ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                    HERMES v2 SERVER (Node.js)                            │
│                                                                         │
│   HTTP Server (60+ endpoints)          MCP Server (42 tools, stdio)     │
│   ├── /api/ask                         ├── detect_signal                │
│   ├── /api/graphify/*                  ├── compose_context              │
│   ├── /api/executor-pool/*             ├── executor_pool                │
│   ├── /api/projects/*                  ├── governance_memory_search     │
│   └── ...                              └── ...                          │
│                                                                         │
│   ┌───────────────────── CORE PIPELINE ──────────────────────────────┐  │
│   │                                                                   │  │
│   │   Input → Signal Detection → Mission Classify → Route            │  │
│   │                                                                   │  │
│   │   Light path:  memory recall → LLM call → store answer           │  │
│   │   Heavy path:  parallel roles → quality eval → judge → answer    │  │
│   │   Executor:    PM gate → batch plan → worker spawn → patch apply │  │
│   │                                                                   │  │
│   └───────────────────────────────────────────────────────────────────┘  │
│                                                                         │
│   ┌─────────────┐    ┌──────────────┐    ┌─────────────────────────┐   │
│   │  9Router    │    │ Graphify CLI │    │ External Workers        │   │
│   │ (LLM proxy) │    │ (read-only)  │    │ (OpenCode / Claude Code)│   │
│   └──────┬──────┘    └──────┬───────┘    └────────────┬────────────┘   │
│          │                   │                         │                 │
└──────────┼───────────────────┼─────────────────────────┼─────────────────┘
           │                   │                         │
           ▼                   ▼                         ▼
┌──────────────────┐  ┌──────────────────┐  ┌──────────────────────────┐
│ 15+ LLM APIs    │  │ Project Source   │  │ Git Worktrees / Files    │
│ (OpenAI, Claude, │  │ Code (read)     │  │ (write, PM-gated)        │
│  Gemini, local)  │  │                  │  │                          │
└──────────────────┘  └──────────────────┘  └──────────────────────────┘
```

---

## PostgreSQL vs Graphify — Different Jobs

```
┌─────────────────────────────────────────────────────────────────┐
│                                                                   │
│   POSTGRESQL (State & Memory)         GRAPHIFY (Code Evidence)    │
│   ════════════════════════            ════════════════════════    │
│                                                                   │
│   "Apa yang TERJADI?"                 "Kode ini STRUKTUR-nya     │
│                                        gimana?"                   │
│                                                                   │
│   Stores:                             Produces:                   │
│   • Sessions (siapa ngobrol)          • graph.json (nodes/edges)  │
│   • Knowledge (Q&A pairs)             • GRAPH_REPORT.md           │
│   • Feedback (corrections)            • GRAPH_TREE.html           │
│   • Jobs (executor runs)                                          │
│   • Artifacts (generated files)       Answers:                    │
│   • Audit events (everything)         • "Show auth flow"          │
│   • LLM metrics (cost/token)          • "What calls this fn?"     │
│   • Alerts                            • "Architecture overview"   │
│   • Tasks                             • "How are modules linked?" │
│   • Signal detections                                             │
│                                                                   │
│   ┌─────────┐                         ┌─────────────────┐        │
│   │ Always  │ ← every request         │ On-demand only  │        │
│   │ running │    reads/writes          │ (build + query) │        │
│   └─────────┘                         └─────────────────┘        │
│                                                                   │
│   Connection: DATABASE_URL             Connection: CLI child      │
│   Persistent: yes                      Persistent: no (file I/O)  │
│   Required: yes (Hermes won't start)   Required: no (optional)    │
│                                                                   │
└─────────────────────────────────────────────────────────────────┘
```

### When each is used:

| Question Type | Uses | Why |
|---------------|------|-----|
| "Status task X?" | PostgreSQL (tasks table) | Task state is persistent data |
| "Apa yang berubah hari ini?" | PostgreSQL (audit_events) | Event log |
| "Show me payment flow in code" | Graphify (query) | Code structure question |
| "Cost LLM bulan ini?" | PostgreSQL (llm_metrics) | Metrics stored in DB |
| "Architecture project X?" | Graphify (report/tree) | Codebase map |
| "Siapa yang approve task ini?" | PostgreSQL (executor_jobs) | Job ownership |
| "Fungsi X dipanggil dari mana?" | Graphify (query) | Call graph |

---

## Graphify Flow (Step by Step)

```
STEP 1: Build (one-time per project, refresh when stale)
═══════════════════════════════════════════════════════

PM clicks "Build Graph" on Dashboard
       │
       ▼
POST /api/projects/build-graphify { path, projectSlug }
       │
       ▼
hermes-v2-server.ts
       │
       ▼
lib/graphify.ts → runGraphifyBuild()
       │
       ├── 1. Validate path (workspace boundary check)
       ├── 2. Resolve .graphifyignore (auto-detect stack → preset)
       ├── 3. Spawn: graphify update <path>
       ├── 4. Parse output (nodes/edges count)
       └── 5. Generate tree HTML
       │
       ▼
Output: <project>/.graphify/
       ├── graph.json        (nodes + edges + relations)
       ├── GRAPH_REPORT.md   (summary)
       └── GRAPH_TREE.html   (visual tree)


STEP 2: Query (when PM asks code/architecture question)
═══════════════════════════════════════════════════════

PM asks: "Show me the payment flow"
       │
       ▼
POST /api/graphify/query { projectSlug, question }
       │
       ▼
lib/graphify.ts → runGraphifyQuery()
       │
       ├── 1. Find graph.json for project
       ├── 2. Spawn: graphify query "<question>" --graph <path> --budget 4000
       └── 3. Return: answer text + relevant node labels
       │
       ▼
Response: { answer, nodes: ["PaymentController", "OrderService", ...] }


STEP 3: Status (Dashboard displays freshness)
═══════════════════════════════════════════════

GET /api/graphify/status?project=my-monorepo
       │
       ▼
lib/graphify.ts → checkGraphifyStatus()
       │
       ├── Check CLI available
       ├── Read graph.json mtime → fresh/stale
       ├── Count nodes/edges
       └── Read .graphify/branch.json lifecycle
       │
       ▼
Response: { available: true, freshness: "stale", ageHours: 168, nodes: 38854 }
```

---

## Complete Data Flow (End to End)

```
PM asks question via Telegram/Dashboard/MCP
       │
       ▼
┌─── SIGNAL DETECTION ───┐
│ LIGHT / MEDIUM / HEAVY │
└────────────┬───────────┘
             │
             ▼
┌─── MISSION CLASSIFY ────────────────────────────┐
│ Which project? What domain? What posture?        │
│ Read from: PostgreSQL (projects, sessions)       │
└────────────┬────────────────────────────────────┘
             │
             ▼
┌─── CONTEXT BUILD ───────────────────────────────┐
│ Gather evidence:                                 │
│  • PostgreSQL → knowledge, past answers, tasks   │
│  • Graphify → code structure (IF code question)  │
│  • File system → registry, briefs, docs          │
│  • Memory search → governance decisions          │
└────────────┬────────────────────────────────────┘
             │
             ▼
┌─── LLM CALL (via 9Router) ──────────────────────┐
│ Send context + question to model                 │
│ Model chosen by role (architect/planner/audit)   │
└────────────┬────────────────────────────────────┘
             │
             ▼
┌─── STORE RESULT ────────────────────────────────┐
│ PostgreSQL:                                      │
│  • knowledge (if good answer)                    │
│  • audit_events (always)                         │
│  • llm_metrics (token/cost)                      │
│  • signal_detections (trail)                     │
└────────────┬────────────────────────────────────┘
             │
             ▼
        Return answer to PM
```

---

## Summary: Who Does What

| Component | Role | Analogy |
|-----------|------|---------|
| **Hermes Server** | Brain + coordinator | Project manager |
| **PostgreSQL** | Long-term memory | Filing cabinet |
| **Graphify** | Code X-ray (read-only) | Microscope |
| **9Router** | LLM traffic cop | Phone switchboard |
| **External Workers** | Hands (write code) | Junior devs |
| **Dashboard** | Eyes (monitoring) | Control panel |
| **MCP** | API for agents (Claude/Cline) | Intercom |

---

## Key Insight for Solo Dev

```
Lo gak perlu semua running sekaligus.

MINIMUM VIABLE:
  ✅ PostgreSQL (required)
  ✅ Hermes Server (required)
  ✅ 9Router or direct API key (required for LLM)

OPTIONAL (tambah kalau perlu):
  ⬜ Graphify (only when code questions needed)
  ⬜ Dashboard (only for monitoring)
  ⬜ External Workers (only for code execution)
  ⬜ Telegram (only for mobile access)
```

---

## Current Truth Update — 2026-07-02

This topic is a plain-language snapshot. Living architecture should move under `docs/architecture/`.

Missing/added lanes to track:
- `task_swarm`: per-target reviewer/audit/qa roles + judge + aggregate.
- Async executor lane: `executor_dispatch`, `executor_status`, `executor_list`.
- `batch_audit`: PM-gated heavy audit path.
- Route modules live under `architecture/scripts/hermes/routes/*`.
- 9Router has config/model fallback behavior; document provider fallback separately.
- Failure flows still need explicit diagrams: LLM timeout, DB unavailable, MCP error, Graphify error, PM-gated executor.
- PostgreSQL table map should be generated from migrations, not hand-guessed.

*End of architecture flow doc*
