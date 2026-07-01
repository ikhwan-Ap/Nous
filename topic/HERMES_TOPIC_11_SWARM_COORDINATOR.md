# HERMES_TOPIC_11 — Swarm Coordinator (Hermes-Native Multi-Agent Layer)

**Date:** 2026-07-01
**Status:** IN-ANALYSIS
**Scope:** Hermes framework multi-agent coordination
**Artifact:** TOPIC-11
**Parent:** HERMES_TOPIC series (topic/)
**Related:** TOPIC-9 ECC Adoption, HERMES_V2_FEATURE_CATALOG.md

---

## 1. Position

Swarm belongs in Hermes, but not as an ECC clone.

ECC pattern: subagents inside CLI/session.
Hermes pattern: PM-gated governance server + external workers + persistent jobs.

So swarm = **coordination layer on top of existing executor infrastructure**.

---

## 2. Existing Building Blocks (Verified)

| Component | Status | Existing File |
|-----------|--------|---------------|
| Composer parallel roles | ⚠️ partial | `architecture/scripts/hermes/lib/composer-chain.ts` |
| External CLI workers | ✅ | `architecture/scripts/hermes/lib/external-worker.ts` |
| Worker batching | ✅ | `planExternalWorkerBatches()` |
| Worker contract parsing | ✅ | `architecture/scripts/hermes/lib/worker-contract.ts` |
| Patch apply + judge | ✅ | `architecture/scripts/hermes/lib/executor-pool.ts` |
| Async dispatch | ✅ | `architecture/scripts/hermes/lib/executor-dispatch.ts` |
| Job persistence | ✅ | `architecture/scripts/hermes/lib/executor-persistence.ts` |
| PM gate / allowed files | ✅ | `executor_pool` input contract |

Current composer = **role-parallel but staggered** (`staggerMs` default 2000), so reviewer/audit/qa do not start at the exact same time.
Current workers = **one-shot fire + parse**.
Swarm = **eyes + brain + gate + hands coordination layer** over existing composer/executor infrastructure.

---

## 3. Missing Layer

| Missing | Effort | Notes |
|---------|--------|-------|
| Agent Registry | Low | Track active agents, role, project, worktree, status |
| Task Dependency Graph | Low | Task A blocks Task B; topological check |
| Agent Push/Notify | Medium | MCP request-driven; need poll/status endpoint first |
| Worktree Management | Low | `git worktree` wrapper + cleanup |
| Swarm API | Medium | `/api/swarm/register`, `/api/swarm/status`, `/api/swarm/claim` |
| MCP Swarm Tools | Medium | `swarm_register`, `swarm_check_deps`, `swarm_claim_task` |
| Long-lived Agent State | Medium | Extend executor jobs or new table |

---

## 4. Proposed Minimal Design

```
PM task
  → advisor/composer orchestrator
      ├─ eyes: scoped file scanner (repoListFiles + readFileSync, no LLM)
      ├─ brain: parallel composer roles OR target-swarm calls
      ├─ gate: mission/action/PM/allowedFiles
      └─ hands: executor_dispatch / executor_pool
```

### 4.1 Brain Modes

| Mode | Shape | Example | Goal |
|------|-------|---------|------|
| role-parallel | `roles[] × same evidence` | reviewer + audit + qa review same issue | Cross-role judgment |
| target-swarm | `targets[] × one role` | audit 10 tables in parallel | Fast scoped analysis |
| executor-swarm | `tasks[] × allowedFiles[]` | fix 10 independent files | Parallel safe execution |

### 4.2 Required Upgrade

1. Composer must get **eyes** first:
   - explicit `includePaths`, `patterns`, `targets`, `includeExtensions`
   - read real project files before LLM call
   - no broad repo crawl by default
2. Composer role-parallel must support **true immediate parallel**:
   - default `staggerMs=0` for safe/read-only analysis
   - keep stagger only for provider rate-limit fallback
3. Target-swarm must support:
   - N targets → N parallel calls
   - one chosen role (`audit` / `reviewer` / `qa`)
   - one optional composer judge at end
4. Executor handoff must stay gated but less annoying when safe:
   - if composer generated executor pack with exact `allowedFiles`
   - and PM approves that scope
   - executor_pool can run parallel tasks without asking per file

No autonomous broad execution.
No agent writes outside allowed files.
No merge without judge + PM gate.

---

## 5. Data Model (Minimal)

```sql
swarm_agents(id, name, role, project_slug, worktree_path, status, last_seen_at)
swarm_tasks(id, title, status, assigned_agent_id, allowed_files, depends_on, artifact_id)
swarm_events(id, agent_id, task_id, event_type, payload, created_at)
```

Could also reuse `executor_jobs` first before adding tables.

---

## 6. First Implementation Slice

1. No persistent agents yet.
2. Upgrade `parallel_composer_chain` into swarm-capable advisor lane:
   - add eyes params: `targets`, `includePaths`, `patterns`, `includeExtensions`, `maxFileChars`
   - read files before LLM calls
   - role-parallel: reviewer/audit/qa start together by default (`staggerMs=0`)
   - target-swarm: N files/tasks run in parallel with one role
   - optional single judge after swarm results
3. Deprecate public `project_forensics_scan`; keep scanner internals.
4. Add executor handoff contract:
   - composer result can produce `executorTaskPack`
   - `allowedFiles` derived from scanned targets
   - PM approval unlocks executor_pool parallel run for that scope
5. Add task dependency graph validation.
6. Add worktree allocation helper.
7. Add status dashboard/API.

Only after stable: persistent agent registration.

---

## 7. Relationship to ECC

ECC contributes:
- subagent lifecycle naming
- hook ideas: `subagent_start`, `subagent_stop`
- scoped tool permission pattern

Hermes contributes:
- PM gate
- allowedFiles
- worker contract
- deterministic patch apply
- audit trail

Verdict: **Swarm is Hermes-native. ECC is inspiration only.**

---

## 8. Task Micro-Swarm Model

Swarm unit terbaik bukan "semua file langsung gas". Unit terbaik = **task**.

```
Task A
  ├─ reviewer ┐
  ├─ audit    ├─ run parallel
  └─ qa       ┘
       ↓
    judge/synthesizer
       ↓
  consolidated artifact + evidence score
```

Each role writes separate role output/artifact:

```
artifacts/<caseId>/
├── task-A/reviewer.json
├── task-A/audit.json
├── task-A/qa.json
└── task-A/judge.json
```

Judge job:
- read all role outputs for one task
- remove hallucinated / unsupported claims
- merge duplicate findings
- score evidence confidence
- produce one final task result

Judge should not simply pick "best role". It should synthesize:

| Input | Judge Treatment |
|-------|-----------------|
| reviewer + audit agree | high evidence score |
| one role claims, no file evidence | low / unverified |
| audit finds security issue | severity can override score |
| qa finds regression risk | add verification step |
| role output generic | downscore |

### 8.1 Concurrency Window

Do not run unlimited tasks at once. Use bounded parallelism:

| Task count | Suggested window |
|------------|------------------|
| 1-3 | run all |
| 4 | window 2 |
| 5-6 | window 2 or 3 |
| 7-10 | window 3 |
| 10+ | window 3 max unless PM overrides |

Flow:

```
Tasks [A,B,C,D,E,F]
window=2

Round 1: A + B
  each task runs reviewer/audit/qa parallel
  each task gets judge
Round 2: C + D
Round 3: E + F
Final: optional global summary (heuristic; LLM only if PM asks)
```

This avoids:
- provider rate-limit chaos
- huge aggregator context
- expensive main LLM burn
- one broken task blocking all work

### 8.2 Execution Handoff

Only judge output can hand off to executor:

```
judge.json
  → allowedFiles derived from task targets
  → patchPlan / executorTaskPack
  → PM approves scope once
  → executor_pool runs safe parallel workers
```

Executor never receives raw role output directly.

---

## 9. Decision Points

### Q1: Start with API or DB?
- Option A: API/status first (fast)
- Option B: DB tables first (cleaner)

### Q2: Agent execution mode?
- Option A: one-shot agents only (current style)
- Option B: persistent polling agents

### Q3: Worktree policy?
- Option A: one worktree per task
- Option B: one worktree per agent

### Q4: Merge policy?
- Option A: deterministic judge only
- Option B: deterministic judge + composer audit for conflicts

### Q5: Composer swarm defaults?
- Option A: read-only analysis uses `staggerMs=0` (true parallel), execution keeps stagger/rate-limit controls
- Option B: all modes keep `staggerMs=2000` safer for provider limits but slower

### Q6: Public tool surface?
- Option A: one public lane: `parallel_composer_chain` with eyes/brain/gate/hands modes
- Option B: rename later to `advisor_run`; keep alias for backward compatibility

---

## 10. Concrete Example

### Audit 10 tables (concurrency window = 3)

```
parallel_composer_chain({
  question: "Audit table consistency",
  mode: "task_swarm",
  roles: ["reviewer", "audit", "qa"],
  targets: [
    "apps/admin/users-table.tsx",
    "apps/admin/orders-table.tsx",
    "apps/admin/products-table.tsx",
    "apps/admin/inventory-table.tsx",
    "apps/admin/payments-table.tsx",
    "apps/admin/invoices-table.tsx",
    "apps/admin/categories-table.tsx",
    "apps/admin/suppliers-table.tsx",
    "apps/admin/customers-table.tsx",
    "apps/admin/reports-table.tsx"
  ],
  concurrencyWindow: 3,
  includeJudge: true
})
```

Flow:

```
10 targets → 10 tasks, window=3

Round 1: task[0] + task[1] + task[2]
  each task: 
    - read file (IO)
    - reviewer + audit + qa PARALLEL (3 LLM calls)
    - task judge (1 LLM call)
  = 4 calls per task × 3 tasks = 12 calls total (but 9 parallel + 3 judge sequential)

Round 2: task[3] + task[4] + task[5] = 12 calls
Round 3: task[6] + task[7] + task[8] = 12 calls
Round 4: task[9] = 4 calls

Total: ~40 calls, BUT:
  - never more than 9 concurrent LLM calls at once
  - no expensive aggregator per batch
  - judge per task is light (sees only 3 role outputs for 1 file)
  - final = heuristic merge of 10 judge.json (free)
```

---

*Status: IN-ANALYSIS — awaiting PM decisions on Q1-Q6*
