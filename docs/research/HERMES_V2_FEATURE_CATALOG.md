# Hermes v2 — Complete Feature Catalog (Deep Dive)

> Generated: 2026-07-01 | Source: Full codebase read  
> Files counted: 87 lib modules + MCP server + HTTP server  
> MCP Tools: 38 registered

---

## Architecture Overview

```
┌───────────────────────────────────────────────────────────────────┐
│                     Hermes v2 System                               │
│                                                                    │
│  ┌─────────────────┐  ┌──────────────────┐  ┌─────────────────┐ │
│  │ MCP Server       │  │ HTTP/v2 Server   │  │ Telegram Bot    │ │
│  │ (38 tools)       │  │ (60+ endpoints)  │  │ (n8n webhook)   │ │
│  └────────┬─────────┘  └────────┬─────────┘  └────────┬────────┘ │
│           │                      │                      │          │
│  ┌────────┴──────────────────────┴──────────────────────┴───────┐ │
│  │                    Core Library (87 modules)                   │ │
│  │                                                               │ │
│  │  Signal → Mission → Route → Pipeline → Judge → Store/Respond │ │
│  └───────────────────────────────────────────────────────────────┘ │
│           │                      │                      │          │
│  ┌────────┴──────────────────────┴──────────────────────┴───────┐ │
│  │  PostgreSQL (event store, memory, sessions, metrics, alerts) │ │
│  └───────────────────────────────────────────────────────────────┘ │
│           │                                                        │
│  ┌────────┴──────────────────────────────────────────────────────┐ │
│  │  External Workers: OpenCode CLI + Claude Code CLI             │ │
│  │  9Router: Multi-provider LLM routing (15+ providers)          │ │
│  │  Mysterium VPN: Privacy proxy for sensitive queries           │ │
│  └───────────────────────────────────────────────────────────────┘ │
└───────────────────────────────────────────────────────────────────┘
```

---

## 1. MCP Tools (38 Total)

### Classification & Routing (4 tools)
| Tool | Purpose |
|------|---------|
| `classify_project_context` | Question → subjectProject/knowledgeSource/llmRole |
| `detect_signal` | Signal tier (LIGHT/MEDIUM/HEAVY/CRITICAL) routing |
| `mission_boundary_check` | Posture/scope/verdict/pmActivation check |
| `runtime_state` | Runtime/mode/autonomous/writeAccess snapshot |

### Safety & Governance (2 tools)
| Tool | Purpose |
|------|---------|
| `action_gate` | allowed_read_only / needs_pm_review / blocked |
| `reconcile_high_risk` | MD vs code reconcile (rbac/tenant/stock/payment) |

### Memory & Search (4 tools)
| Tool | Purpose |
|------|---------|
| `governance_memory_search` | Search curated/clean/final_decisions (no LLM) |
| `critique_answer` | Validate answer vs evidence: verdict + confidence |
| `record_answer_learning` | Store answer to memory if usable |
| `governance_health_check` | Compression cache / memory / parallel readiness |

### Context & LLM (5 tools)
| Tool | Purpose |
|------|---------|
| `compose_context` | Context pack + routing plan (complexity/role/escalation) |
| `synthesize_with_role` | Role model deep reasoning (read-only) |
| `llm_models` | Map role → 9router model from config |
| `request_context_compaction` | Compress context when budget exceeded |
| `project_brief` | Pre-processed task summary (≤500 token) |

### Quick Lookups (6 tools)
| Tool | Purpose |
|------|---------|
| `quiet_decision_lookup` | DEC-xxx / C-xxx decision summary (no LLM) |
| `registry_lookup` | Path → level/sensitivity/authority/blocked |
| `registry_overview` | Registry aggregate: domains, counts, blocks |
| `code_index_summary` | SmartPOS code index aggregate |
| `list_briefs` | 10 curated business flow briefs |
| `task_index` | Task list (summary/active/full mode) |

### Repo Tools (8 tools)
| Tool | Purpose |
|------|---------|
| `repo_status` | Git branch, ahead/behind, modified counts |
| `repo_diff_stat` | Files / insertions / deletions |
| `repo_diff_files` | Changed files with numstat |
| `repo_diff_hunks` | Actual diff lines (max 1000 per hunk) |
| `repo_show_commit` | Commit detail (hash, author, files) |
| `repo_recent_commits` | Recent N commits |
| `repo_read_file` | Read file (registry-gated, blocks sensitive paths) |
| `repo_search` | Git grep (case-insensitive) |

### Composer Pipeline (4 tools)
| Tool | Purpose |
|------|---------|
| `composer_chain` | Sequential role chain with PM gate |
| `parallel_composer_chain` | Multi-role parallel with quality eval + retry |
| `pm_approve_next_role` | PM approves composer step |
| `promote_to_evidence` | Promote chain output to evidence store |

### Executor Lane (4 tools)
| Tool | Purpose |
|------|---------|
| `executor_pool` | Batch patches + external workers + worker judge |
| `executor_dispatch` | Async fire-and-forget (long-running jobs) |
| `executor_status` | Poll dispatched job status |
| `executor_list` | List recent executor jobs |

### Forensics (1 tool)
| Tool | Purpose |
|------|---------|
| `project_forensics_scan` | Multi-role repo scan, batch crawl, judge, findings, patch plan |

---

## 2. Library Modules (87 files → grouped by domain)

### 2.1 Orchestrator & Flow Control
| Module | Purpose |
|--------|---------|
| `orchestrator.ts` | Main brain: smalltalk → memory → search → LLM → parallel exec |
| `signal-detector.ts` | 6-tier signal classification (LIGHT→CRITICAL) |
| `signal-rules.ts` | Pattern-based signal rules |
| `task-router.ts` | Complexity routing → role/mode/budget |
| `advisor-loop.ts` | Multi-stage pipeline (planner→reviewer→qa→audit→executor) |
| `composer-chain.ts` | Parallel multi-model with quality eval + retry |
| `composer-judge-pool.ts` | Multi-judge consensus (3 judges, vote-based) |
| `aggregator.ts` | Merge parallel results into single verdict |
| `conflict-resolver.ts` | Detect cross-role conflicts, escalate to PM |

### 2.2 Governance & Policy
| Module | Purpose |
|--------|---------|
| `action-gate.ts` | Domain-level action blocking (configurable per flow) |
| `mission-classifier.ts` | Mission boundary check + posture classification |
| `policy-matrix.ts` | P-001..P-013 policy enforcement |
| `policy-audit.ts` | Audit trail for policy evaluations |
| `ownership.ts` | Role ownership + PM gate determination |
| `risk-heuristic.ts` | File/action risk scoring |
| `gate.ts` | Gate type definitions |
| `runtime-state.ts` | 3-layer runtime flag (runtime/autonomous/writeAccess) |
| `escalation-tier.ts` | 4-tier escalation (0=self-repair → 3=hard-block) |

### 2.3 External Workers & Execution
| Module | Purpose |
|--------|---------|
| `external-worker.ts` | CLI lane routing (opencode/claude-code), batch planning |
| `executor-pool.ts` | Patch apply + worker judge + safe commands |
| `executor-dispatch.ts` | Async detached process spawn |
| `executor-persistence.ts` | DB persistence for executor jobs |
| `executor-persistence-internal.ts` | Internal persistence helpers |
| `executor-job-persistence.ts` | Job lifecycle (queued→running→finished) |
| `worker-contract.ts` | JSON contract parsing from CLI output |

### 2.4 Context & Memory
| Module | Purpose |
|--------|---------|
| `context-pack.ts` | Structured context assembly (per-role budgets) |
| `context-builder.ts` | Shared context creation + expiry |
| `context-budget.ts` | Token budget management + compaction |
| `memory.ts` | PostgreSQL: store/recall/supersede/reject knowledge |
| `cache-manager.ts` | Context compression + caching |
| `compression-cache.ts` | Compression stats + cache operations |
| `essence-generator.ts` | Generate essence/summary for caching |

### 2.5 Search & Evidence
| Module | Purpose |
|--------|---------|
| `search.ts` | Multi-source evidence retrieval with trust levels |
| `evidence-collector.ts` | Collect evidence across pipeline |
| `reconcile.ts` | MD ↔ code reconciliation for high-risk domains |
| `code-index.ts` | Code symbol extraction + indexing |
| `brief-curated.ts` | Curated business flow briefs |
| `raw-rag.ts` | Raw RAG retrieval |
| `rag-format.ts` | RAG output formatting |

### 2.6 Critic & Quality
| Module | Purpose |
|--------|---------|
| `critic.ts` | Evidence/authority validation, anti-repeat, challenge detection |
| `audit-normalizer.ts` | Normalize scan findings to standard format |
| `audit-consolidation-judge.ts` | Judge consolidated audit reports |
| `audit-patch-planner.ts` | Generate patch plans from audit findings |
| `audit-trail.ts` | Event sourcing for all system actions |

### 2.7 Forensics Pipeline
| Module | Purpose |
|--------|---------|
| `project-forensics.ts` | Multi-role repo crawl + batch scan + LLM judge |
| `artifact-registry.ts` | Case-based artifact tracking |
| `artifact-lifecycle.ts` | Artifact state transitions |
| `artifact-retention.ts` | Cleanup/archive old artifacts |
| `artifact-query.ts` | Query artifacts by case/role/type |

### 2.8 Project & Domain
| Module | Purpose |
|--------|---------|
| `domain.ts` | Domain classification + project stack detection |
| `project-context-router.ts` | Route to correct project context |
| `registry-index.ts` | File registry (sensitivity/tier/authority/blocked) |
| `diff-awareness.ts` | Git diff + risk tagging (per-file policy codes) |
| `repo-tools.ts` | Git operations (status, diff, read, search) |
| `workspace-state.ts` | Per-session state in PostgreSQL |

### 2.9 Model Management (9Router)
| Module | Purpose |
|--------|---------|
| `llm.ts` | LLM client abstraction (chat/model/escalation) |
| `llm-metrics.ts` | Token/latency/cost per model/role |
| `nine-router.ts` | Multi-provider management (15+ providers) |
| `model-discovery.ts` | Auto-discover available models per provider |
| `mysterium.ts` | VPN proxy for privacy-sensitive queries |

### 2.10 Dashboard & Analytics
| Module | Purpose |
|--------|---------|
| `control-room.ts` | Project import, sessions, audit events, learning loop |
| `alerts.ts` | Create/acknowledge alerts (critical/high/medium/low) |
| `reports.ts` | Report generation |
| `scanners.ts` | External scanner report reader |
| `graphify.ts` | Knowledge graph (codebase visualization) |
| `md-index.ts` | Markdown documentation index |
| `impl-events.ts` | Implementation event tracking |

### 2.11 Communication & Conversation
| Module | Purpose |
|--------|---------|
| `conversation.ts` | Topic tracking, shift detection, follow-up |
| `small-talk.ts` | Small talk detection |
| `pm-persona.ts` | PM persona builder |
| `quiet-assistant.ts` | Decision lookup (no-LLM answers) |
| `intent.ts` | Intent classification |

### 2.12 Security
| Module | Purpose |
|--------|---------|
| `redaction.ts` | Secret filter + prompt injection sanitization |
| `tokenizer.ts` | Token counting + context trimming |
| `structured-output.ts` | Output validation |

### 2.13 Infrastructure
| Module | Purpose |
|--------|---------|
| `runtime-config.ts` | Env parsing + defaults |
| `constants.ts` | System constants |
| `utils.ts` | Shared utilities |
| `metadata-source.ts` | Metadata resolution |
| `coverage.ts` | Test coverage tracking |
| `qa.ts` | QA utilities |
| `decision-rationale.ts` | Decision rationale storage |
| `handoff.ts` | Handoff proposal + validation |
| `task-source.ts` | Task ledger reader |
| `advisor-persistence.ts` | Advisor job DB persistence |

---

## 3. HTTP API Endpoints (v2 Server)

### OpenAI-Compatible Chat
- `POST /v1/chat/completions` — OpenAI-compatible chat (main entry)
- `GET /v1/models` — Model list

### Session & Project
- `GET /api/session` — Current workspace session
- `POST /api/project/switch` — Switch active project
- `GET /api/projects` — List known projects
- `POST /api/projects/import` — Import new project

### Advisor Pipeline
- `POST /api/advisor/run` — Run parallel advisor (from MCP redirect)
- `GET /api/advisor/jobs` — List advisor jobs
- `GET /api/advisor/jobs/:id` — Get specific job

### Executor
- `POST /api/executor/pool` — Run executor pool
- `GET /api/executor/jobs` — List executor jobs
- `GET /api/executor/jobs/:id` — Get job status
- `GET /api/artifacts` — List artifacts
- `GET /api/artifacts/:id` — Artifact detail

### External Workers
- `GET /api/external-workers/status` — CLI availability probe
- `GET /api/external-workers/config` — Lane/role config
- `GET /api/external-workers/models` — Available models per lane

### Memory & Analytics
- `GET /api/memory` — Memory stats
- `GET /api/memory/graph` — Memory knowledge graph
- `GET /api/analytics` — Usage analytics
- `GET /api/llm-metrics` — LLM metrics summary
- `GET /api/metrics/tokens` — Token burn metrics

### Governance
- `GET /api/governance/gates` — Gate status overview
- `GET /api/reconcile` — High-risk reconciliation status

### Dashboard
- `GET /dashboard` — Analytics dashboard UI
- `GET /api/dashboard/plans` — Active plans
- `GET /api/dashboard/evidence` — Evidence store
- `GET /api/dashboard/settings` — System settings

### 9Router (Model Management)
- `GET /api/9router/providers` — List providers
- `GET /api/9router/models` — All models
- `GET /api/9router/providers/:id/models` — Provider models
- `POST /api/9router/providers` — Add providers
- `POST /api/9router/models/import` — Import models
- `POST /api/9router/test` — Test model connection
- `POST /api/9router/smoke-test` — Smoke test models

### Control Room
- `GET /api/control-room/learning-loop` — Learning loop status
- `GET /api/sessions` — Session history
- `GET /api/audit/events` — Audit event log
- `GET /api/risk/logs` — Risk event logs
- `POST /api/audit/events` — Write audit event

### Graphify & Docs
- `GET /api/graphify/status` — Knowledge graph status
- `GET /api/graphify/tree` — File tree
- `GET /api/graphify/report` — Graph report
- `GET /api/scanners` — Scanner reports
- `GET /api/md-index` — Markdown doc index
- `GET /api/impl-events` — Implementation events
- `GET /api/storage/summary` — Storage summary
- `GET /api/browse-dirs` — Directory browser

### Alerts
- Routes handled by `routes/alerts-routes.ts`

---

## 4. Execution Lanes (External Workers)

```
┌──────────────────────────────────────────────────────┐
│               External Worker System                  │
│                                                      │
│  Lane: opencode_generic                              │
│  ├── CLI: opencode / opencode.cmd                    │
│  ├── Roles: executor, general, qa                    │
│  ├── Model: via 9router (e.g. Executor alias)        │
│  └── Mode: `opencode run --model X <prompt>`         │
│                                                      │
│  Lane: claude_code_craft                             │
│  ├── CLI: claude / claude.cmd                        │
│  ├── Roles: ui_executor, diff_surgeon,               │
│  │          test_repair, pr_reviewer_craft           │
│  ├── Model: anthropic/claude-sonnet-4                │
│  ├── Mode: `claude -p <prompt> --max-turns 8`        │
│  └── Tool scope: per-role allowlist (Bash(npm:*))    │
│                                                      │
│  Shared Features:                                    │
│  ├── JSON Worker Contract (strict parsing)           │
│  ├── Worker Judge (conflict detection)               │
│  ├── Isolated env (XDG_DATA_HOME per worker)         │
│  ├── Batch planning (max 8 parallel)                 │
│  ├── Timeout (300s default)                          │
│  └── Role-based model lineup (config-driven)         │
└──────────────────────────────────────────────────────┘
```

### Worker Contract Protocol:
```json
{
  "verdict": "pass|fail|needs_review",
  "confidence": 85,
  "patches": [
    { "path": "src/foo.ts", "oldString": "...", "newString": "..." }
  ],
  "commands": ["npm run typecheck"],
  "summary": "What was done"
}
```

### CLI Tool Scoping (Claude Code Craft):
```
ui_executor    → Read, Edit, Bash(npm run typecheck), Bash(npm run lint*)
diff_surgeon   → Read, Edit, Bash(npm run typecheck), Bash(npx tsc *)
test_repair    → Read, Edit, Bash(npm test *), Bash(npm run test*), Bash(npm run typecheck)
pr_reviewer    → Read, Bash(git diff *), Bash(git status *)
```

---

## 5. Core Flow (Orchestrator)

```
User Input
    │
    ├── SmallTalk? → template response (no LLM)
    ├── TopicIntro? → scope clarification (no LLM)
    ├── Ambiguous? → scope choice prompt
    │
    ├── Signal Detection → tier classification
    │       LIGHT: memory/quiet lookup only
    │       MEDIUM: search + single LLM
    │       HEAVY: parallel composer chain
    │       CRITICAL: full pipeline + PM gate
    │
    ├── Mission Classifier → posture (read-only | advisory | gated)
    ├── Task Router → complexity (simple | moderate | high | execution)
    │       mode: light | team_review | execution
    │
    ├─── [Light Mode] ──────────────────────────────
    │   ├── Memory recall? → return cached
    │   ├── Challenge signal? → re-evaluate
    │   ├── Search sources → evidence hits
    │   ├── Reconcile high-risk → MD vs code
    │   ├── LLM loop (max 3 iterations):
    │   │   ├── Build context (scope + evidence + ownership)
    │   │   ├── Ask role (picks role per iteration):
    │   │   │   i=1: architect, i=2: planner, i=3: reviewer
    │   │   ├── Critic evaluation
    │   │   └── Early stop if confidence ≥ threshold
    │   ├── Store to memory (if usable + confidence ≥ 50)
    │   └── Return formatted answer + posture footer
    │
    └─── [Parallel Mode] ───────────────────────────
        ├── Build shared context ONCE
        ├── Run parallel composer chain:
        │   team_review: [reviewer, audit, qa]
        │   execution:   [architect, planner, reviewer, audit]
        │   Each role gets DIFFERENT model (spread strategy)
        │   Each role gets fallback model list
        ├── Quality evaluation per role
        ├── Verification loop (retry low-quality roles, max 2)
        ├── Aggregator: merge results
        ├── Conflict resolver: detect disagreements
        ├── IF genuine conflict → composer judge pool (3 judges)
        ├── Cost tracking per model
        └── Return verdict + confidence + evidence
```

---

## 6. Forensics Pipeline (Deep)

```
project_forensics_scan
    │
    ├── Scope: includePaths + patterns + extensions
    ├── Exclude: node_modules, .next, .git (always)
    │
    ├── File Discovery: git ls-files → filter
    ├── Batch: split files into groups (default 12/batch, max 50 batches)
    │
    ├── Per Batch:
    │   ├── Read file contents (max 6000 chars each)
    │   ├── Build batch context
    │   ├── Run N roles in parallel:
    │   │   ├── architect (structural/coupling/naming)
    │   │   ├── planner (fix plan/ordering)
    │   │   ├── qa (behavior/validation/edge-cases)
    │   │   ├── reviewer (correctness/maintainability)
    │   │   └── audit (security/auth/isolation)
    │   ├── Each role returns JSON: { findings[], pipelineNotes[] }
    │   ├── Parse findings: severity, file, confidence
    │   └── Judge batch (heuristic + LLM composer pool)
    │
    ├── Aggregate all batches
    ├── Final judge: overall verdict + confidence
    │
    ├── Optional post-processing:
    │   ├── prepareExecutorPack: generate patch plan
    │   ├── judgeConsolidation: LLM judge on consolidated report
    │   └── persistArtifact: store in ArtifactRegistry
    │
    └── Output: findings[], severityCounts, verdict, patchPlan?
```

---

## 7. What's ALREADY in Place for Multi-Agent Swarm

### Building Blocks Assessment:

| Component | Status | Location | Notes |
|-----------|--------|----------|-------|
| External Worker Spawn | ✅ Production | `external-worker.ts` | opencode/claude-code, async spawn |
| Worker Batch Planning | ✅ Production | `planExternalWorkerBatches()` | Up to 8 parallel workers |
| CLI Tool Scoping | ✅ Production | `claudeAllowedToolsForRole()` | Per-role Bash allowlist |
| Isolated Worker Env | ✅ Production | `workerRunEnv()` | XDG dirs per worker |
| Worker Contract | ✅ Production | `worker-contract.ts` | JSON verdict/patches/commands |
| Worker Judge | ✅ Production | `executor-pool.ts` | Cross-file conflict detection |
| Job Persistence | ✅ Production | `executor-persistence.ts` | PostgreSQL job tracking |
| Async Dispatch | ✅ Production | `executor-dispatch.ts` | Detached process, poll status |
| Workspace Session | ✅ Production | `workspace-state.ts` | Per-session project/branch |
| Artifact Registry | ✅ Production | `artifact-registry.ts` | Case-based artifact lifecycle |
| Alert System | ✅ Production | `alerts.ts` | Create/acknowledge alerts |
| Multi-Project | ✅ Production | `domain.ts` + workspace | Known projects, switch project |
| Git Diff Awareness | ✅ Production | `diff-awareness.ts` | Branch, modified files, risk tags |
| Advisor Pipeline | ✅ Production | `advisor-loop.ts` | Multi-stage with presets |
| Quality Eval + Retry | ✅ Production | `composer-chain.ts` | Quality score, re-run low roles |
| Multi-Judge Consensus | ✅ Production | `composer-judge-pool.ts` | 3 judges, vote, consensus |

### Gap for Swarm:

| Component | Status | What Needed | Effort |
|-----------|--------|-------------|--------|
| Agent Registry | ❌ | Track N concurrent CLI agents + assignment | Low |
| Task Dependency Graph | ❌ | Task A blocks Task B | Low |
| Agent Notification | ❌ | Push "you can start" to agent via MCP | Medium |
| Worktree Management | ❌ | Create/cleanup git worktrees | Low |
| Swarm API | ❌ | /swarm/assign, /swarm/status | Medium |
| MCP Swarm Tools | ❌ | swarm_register, swarm_check_deps | Medium |
| Long-lived Agent | ⚠️ | executor_dispatch exists but fire-and-forget | Medium |

### Key Insight:
Hermes sudah punya **95% building blocks**. Missing layer = thin **coordination** on top of existing worker infra. Current workers are "one-shot" (fire, wait, parse contract). Swarm = "persistent agents that coordinate".

---

## 8. Security Architecture

```
Layer 1: Input Sanitization
├── Prompt injection detection (4 patterns)
├── Secret redaction (PEM, API keys, env files)
└── Path traversal prevention (normalize, reject ../)

Layer 2: Classification Gates  
├── Registry-gated file access (blocked paths)
├── Action gate (domain-level allow/block)
├── Mission boundary check
└── Risk heuristic scoring

Layer 3: Governance
├── Policy matrix (P-001..P-013)
├── PM gate for high-risk actions
├── Ownership resolution (who owns this domain?)
├── Escalation tiers (0-3)
└── Runtime state flags (3 independent flags)

Layer 4: Execution Controls
├── allowedFiles whitelist (max 50)
├── Safe command allowlist
├── Worker contract parsing (reject malformed)
├── Worker judge (cross-file conflict)
└── PM approval required for all writes
```

---

## 9. Data Model (PostgreSQL)

Key tables:
- `workspace_sessions` — Active sessions per user/source
- `knowledge` — Stored Q&A pairs with confidence/trust
- `feedback` — User corrections + challenges
- `executor_jobs` — Job lifecycle (queued/running/finished/failed)
- `advisor_jobs` — Advisor pipeline runs
- `artifacts` — Generated artifacts with lifecycle state
- `audit_events` — All system events (event sourcing)
- `llm_metrics` — Token/latency/cost per model/role
- `alerts` — System alerts with severity/acknowledgment
- `projects` — Registered projects with metadata
- `signal_detections` — Signal tier audit trail
- `tasks` — Task ledger (hermes + project tasks)

---

## 10. Config Files

| File | Purpose |
|------|---------|
| `config/hermes-llm.json` | Models, parallel config, external workers, lanes |
| `config/pipeline-presets.json` | Advisor stage configs (low/medium/high/critical) |
| `config/action-gate-flows.json` | Domain-specific action blocking rules |
| `config/signal-rules.json` | Custom signal detection patterns |
| `.env` | Runtime flags, DB URL, API keys |

---

*End of Feature Catalog*
