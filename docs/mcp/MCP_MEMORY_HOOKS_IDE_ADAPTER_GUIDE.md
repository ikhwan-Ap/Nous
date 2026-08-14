# MCP Memory Hooks, IDE Adapters & Production Honesty Guide

**Date:** 2026-08-06  
**Audience:** PM, Nous agents, IDE integrators  
**Truth sources:** `architecture/src/lib/commands/hooks.ts`, `hook-builtins.ts`, `mcp-server.ts`, `memory-hybrid.ts`, `tool-schemas.ts`, `MCP_HAPPY_PATH.md`, Chronalyn README + routing policies (external)

**Status:** PRODUCTION = **PARTIAL** — code landed for Phases 1–4; formal gate sign-off still open. This doc includes ampas, not cheerleading.

---

## A. Memory hooks — where they live and what they actually do

### Hook registry (in-process, MCP server only)

| Event | Emitted from | Built-in handler today | Persists? |
|-------|--------------|------------------------|-----------|
| `pre_tool` | `mcp-server.ts` on every `tools/call` | console.log only | **No** |
| `post_tool` | `mcp-server.ts` after tool returns | console.log + **selective memory auto-hook** (`memory-hook.ts`) when `HERMES_MEMORY_AUTO_HOOK=true` | Optional Postgres (fail-closed) |
| `pre_context` | `compose_context` handler (before pack build) | none registered | **No** |
| `compose_context` | `compose_context` handler (after pack build) | none registered | **No** |
| `post_critic` | `critique_answer` handler | `recordCriticFeedback()` → rule proposals (local FS) | Partial (feedback patterns, not chat memory) |
| `pre_executor` | `executor-pool.ts` before patch/commands | console.log only | **No** |
| `pre_merge` | executor merge path | skill validation warnings | **No** (warn only) |
| `session_start` | advisor-loop job start | console.log only | **No** |

**Registration:** `registerBuiltinHooks()` runs at MCP server startup (`mcp-server.ts`). Memory auto-hook is registered on `post_tool` (env-gated); other builtins remain mostly telemetry / feedback / skill validation.

### What is NOT a hook (but agents confuse them)

| Mechanism | Location | What it does |
|-----------|----------|--------------|
| **`memory_*` MCP tools** | `memory-hybrid.ts` + tool-handlers | Explicit agent/PM calls → Postgres `memory_records` + `memory_outbox` |
| **`record_answer_learning`** | tool-handlers | Critique-gated write to `assistant_knowledge` (confidence ≥50, not `discuss_further`) |
| **`compose_context`** | tool-handlers + context-builder | Builds routing pack; emits hooks but does not auto-retain |
| **G-004 tool output budget** | `mcp-server.ts` + `context-budget.ts` | Summarize/artifact-only for huge JSON returns (>12K / >30K chars) — **not memory** |
| **Auto-promote** | conflict-resolver + composer-chain | FS evidence registry on clean PASS — **not** `memory_retain` |

### Post_tool selective retain — **SHIPPED (fail-closed)**

Code: `architecture/src/lib/commands/memory-hook.ts`, registered from `hook-builtins.ts`.

| Gate | Behavior |
|------|----------|
| `HERMES_MEMORY_AUTO_HOOK` | Default **false** / unset → no retain (fail-closed) |
| Whitelist | `promote_to_evidence`, `project_ensure`, `job_status` / `parallel_composer_status` / `executor_status` **only** when terminal **succeeded** |
| Checkpoint | If evidence pointer present (`path`/`caseId`/`artifactId`) → try `memory_checkpoint`; on reject/DB skip → fall back to short `memory_retain` |
| Never | `browser_*`, `memory_*` (no recursion), raw large JSON dumps, secret-like content, list/poll-in-progress statuses |
| Cap | Content ≤500 chars; `recordClass` heuristic; `metadata.source=hook_post_tool` |
| DB down | Silent skip + log — **does not break MCP** |

Skill (agent auto-instruct): `skills/governance/hermes-memory/SKILL.md`.

### Enable auto memory

**3 steps (pick your IDE):**

1. **Env (all IDEs)** — set on the MCP server process (not only the chat shell):
   ```powershell
   $env:HERMES_MEMORY_AUTO_HOOK = "true"
   $env:HERMES_ROOT = "D:\App\laragon\www\JS-Project\hermes"
   $env:HERMES_PROJECT_SLUG = "hermes"
   $env:HERMES_DATABASE_URL = "postgresql://..."
   npm run hermes:mcp
   ```
   Check: `npm run hermes:memory:hook-status`. Instructions echo: `npm run hermes:memory:hook-on`.

2. **Cursor** — MCP config: command `npm`, args `["run","hermes:mcp"]`, cwd = repo root, env block includes `HERMES_MEMORY_AUTO_HOOK=true` + DB/root/slug. Add project rule or skill pointer to `skills/governance/hermes-memory/SKILL.md` so agents still call `memory_recall` / `evidence_inspect` manually at session start (hook does **not** replace recall).

3. **Claude Code** — same MCP env. Practical snippets:
   - **SessionStart** (settings hooks or CLAUDE.md): remind to load `skills/governance/hermes-memory/SKILL.md` and run `memory_status` / `memory_recall` for continuity — not as PASS proof.
   - **PostToolUse**: optional reminder only; **do not** dump tool JSON into chat memory. Prefer the Hermes MCP in-process `post_tool` hook (already retains when env on). If you add a Claude hook script, call Hermes MCP tools selectively — never paste raw tool payloads.

```json
// .claude/settings.json — illustrative permissions + env for MCP server
{
  "env": {
    "HERMES_MEMORY_AUTO_HOOK": "true",
    "HERMES_ROOT": "D:/App/laragon/www/JS-Project/hermes",
    "HERMES_PROJECT_SLUG": "hermes"
  }
}
```

SessionStart reminder (CLAUDE.md or hook message):

```text
Load skills/governance/hermes-memory/SKILL.md.
Call memory_status / memory_recall for resume hints only.
Auto-retain runs inside hermes-governance post_tool when HERMES_MEMORY_AUTO_HOOK=true.
Always evidence_inspect + repo_* before current-state claims.
```

### DANGEROUS for LLM chat

| Anti-pattern | Why it hurts |
|--------------|--------------|
| Dumping full MCP tool JSON into chat context | G-004 may truncate; middle evidence lost; model treats stale blob as truth |
| `memory_recall` → “PASS” / “file X is clean” | `mayTreatAsPassProof=false` by contract; recall is ILIKE preview only |
| `memory_checkpoint` without resolvable pointer | Rejected — but agents may still *claim* checkpoint in prose |
| `record_answer_learning` on low-confidence answers | Rejected to feedback — but agent may repeat bad answer anyway |
| `promote_to_evidence` → cite as current state | Promote ≠ forever-true; `evidence_inspect` default `current_state` → `maySupportClaim=false` |
| `compose_context` pack as proof of repo now | Pack is built at call time; async jobs may freeze snapshot — still revalidate with `repo_*` for “now” |

### Where hooks *should* sit (target architecture)

```text
IDE chat layer (Cursor / Claude / Cline)
  → Agent calls MCP tools directly (same thread)
  → pre_tool/post_tool: audit + optional redacted retain (`HERMES_MEMORY_AUTO_HOOK`)
  → compose_context/pre_context: metrics only; NO auto-write to memory

Project OS evidence layer
  → composer/executor artifacts → FS + case registry
  → promote_to_evidence(caseId) → evidence path + optional assistant_knowledge
  → evidence_inspect → freshness gate before citing
  → memory_checkpoint(content, caseId|path) → pointer only, after inspect resolves

Continuity layer (lowest trust)
  → memory_retain (explicit PM/agent decision)
  → memory_recall (session resume hints)
  → NEVER mixed into PASS verdicts or executor gates
```

**Rule:** Chat hooks = observability + optional redacted summaries. **Evidence truth = FS promote + repo_* + inspect**, not recall.

---

## B. Chronalyn (hermes-memory-router) vs Hermes `memory_*`

Chronalyn = Python plugin for **Hermes Agent** (Nous desktop agent), not this MCP repo. Hermes governance MCP implements a **parallel policy** in TypeScript/Postgres.

### Policy comparison

| Dimension | Chronalyn RC | Hermes MCP Phase 4 |
|-----------|--------------|---------------------|
| **Normal turn** | Hindsight only | `memory_retain` → Postgres `kind=turn` |
| **Checkpoint** | Hindsight + Mnemosyne (dual mode) | `memory_checkpoint` + **must** resolve evidence pointer via `evidence_inspect` |
| **Recall** | Hindsight first; **merged recall = never** | `memory_recall` — concise hits; **no evidence blob merge**; `mayTreatAsPassProof=false` |
| **Failover** | Mnemosyne checkpoints only | Not implemented (comment: optional later) |
| **Storage** | SQLite control DB + external Hindsight/Mnemosyne APIs | Postgres `memory_records` + `memory_outbox` (V1 target=postgres/sent) |
| **Raw tool messages** | **Never retained** (explicit) | **Never retained** — selective short summaries only when `HERMES_MEMORY_AUTO_HOOK=true` (whitelist) |
| **Verification** | Mnemosyne “verification level” + evidence on checkpoint | `verification_level=informational` only — **explicit anti-theater**; trust = pointer + promote path |
| **Forget** | plan/apply + CLI admin | `memory_forget_plan/apply` — **default OFF** (`HERMES_MEMORY_FORGET_ENABLED`) |
| **Integration** | `$HERMES_HOME/plugins/chronalyn/` exclusive provider | MCP stdio `hermes-governance` — any IDE with MCP |
| **Production honesty** | RC; local fakes ≠ prod soak | PARTIAL gate; migration ops required |

### What to steal from Chronalyn

1. **Fixed routing policy** — no model-invented dual-writes (`NORMAL→retain`, `CHECKPOINT→pointer`, `MERGED RECALL→never`).
2. **Explicit “raw tool messages never retained”** — implement as post_tool whitelist + size cap when we add hooks.
3. **Operator-only policy changes** — routing not negotiable in chat.
4. **Separate uninstall vs data delete** — mirror for `memory_forget_*` (already soft-delete with audit rows).
5. **Environment binding** — Chronalyn refuses DB profile mismatch; we should enforce `projectSlug` + DB project_id consistency (partial via `resolveProjectId`).

### What to reject

1. **SQLite outbox as primary** — we already committed Postgres (`HERMES_MCP_EVIDENCE_MEMORY_OS_PLAN`).
2. **Mandatory Hindsight/Mnemosyne** — external SaaS dependency + cost; breaks offline/dev without keys.
3. **Hermes Agent plugin-only path** — excludes Cursor/Cline/Claude Code aggregators.
4. **Mnemosyne verification_level theater** — Hermes correctly marks informational only.
5. **Chronalyn `memory_router_*` tool names in MCP** — keep `memory_*` contracts stable.

### Hermes MCP path — better / worse

| Better | Worse |
|--------|-------|
| Single MCP surface for 72 tools + evidence + composer + repo | No automatic Hindsight semantic recall — ILIKE only |
| Multi-IDE stdio (`npm run hermes:mcp`) | Requires `HERMES_DATABASE_URL` for live memory (soft-fail without) |
| Aggregator-friendly `job_status`, `evidence_inspect` | No Python `chronalyn doctor` UX yet |
| Evidence pointer gate on checkpoint | Outbox fan-out to external backends not wired (postgres-only ack) |
| Anti-halu Core never deprecated; post_tool selective retain shipped fail-closed | Auto-hook off until PM sets env; ILIKE recall only |

---

## C. IDE adapters, pipelines, and “hasil”

### Mental model

```text
Agent (Cursor / Claude Code / Cline / generic MCP client)
  → stdio JSON-RPC → hermes-governance (architecture/src/mcp-server.ts)
  → Postgres (optional): assistant_knowledge, memory_records, artifacts, jobs
  → FS: projects/<slug>/nous-workspace/, runtime/evidence/ (+ context-snapshots/), runtime/graphify/ (scan only; memory stays in Postgres)
  → (optional) memory_* for continuity — never PASS proof
```

### One-liner setup per IDE

| IDE | Setup |
|-----|--------|
| **Cursor** | MCP config → command `npm`, args `run hermes:mcp`, cwd = repo root, env `HERMES_ROOT`, `HERMES_DATABASE_URL`, `HERMES_PROJECT_SLUG`. Follow `AGENTS.md` in rules. **No Task/sub-agent for MCP calls.** |
| **Claude Code** | Same stdio server; permissions in `.claude/settings.json` (`mcp__hermes-governance__*`). Extend allowlist when new tools ship. |
| **Cline** | `.clinerules/` (especially `70-mcp-tools.md`, `40-composer-executor.md`) + optional `cline-mcp.json` pointing at `npm run hermes:mcp`. Governance skill optional. |
| **Generic MCP** | `npm run hermes:mcp` or `tsx architecture/src/mcp-server.ts`; server name `hermes-governance`, protocol 2024-11-05. |

**Required env (minimum):**

```powershell
$env:HERMES_ROOT = "D:\App\laragon\www\JS-Project\hermes"
$env:HERMES_PROJECT_SLUG = "hermes"   # or target project
# Optional but needed for memory_*, promote DB inject, job persistence:
$env:HERMES_DATABASE_URL = "postgresql://..."
```

**Memory migration:** apply `architecture/db/migrations/2026-08-06_memory_hybrid.sql` — see [`MCP_MEMORY_MIGRATION_OPS.md`](./MCP_MEMORY_MIGRATION_OPS.md).

### Happy path (do this)

1. `project_ensure({ slug })` — new project
2. `detect_signal` → `classify_project_context` → `project_brief`
3. Work by signal (composer / executor per routing)
4. Async: `dispatch=true` or `executor_dispatch` → poll **`job_status`** only
5. Before citing old output: **`evidence_inspect`** → if current state, **`repo_*`**
6. Continuity: `memory_checkpoint` with caseId/path after inspect; `memory_recall` for resume hints only

### Anti-patterns (waste turns)

| Anti-pattern | Fix |
|--------------|-----|
| Poll `parallel_composer_status` / `executor_list` by default | Use `job_status` |
| Spawn sub-agent to call MCP | Same-thread direct calls |
| `executor=true` on first audit pass | Analysis first; `prepareExecutorPack` or read-only batch |
| Trust `percent` when `progressEstimated=true` | Use `workUnits`, `terminal`, `stopPolling` |
| Cite promoted evidence for “what’s on disk now” | `repo_read_file` / `repo_diff_*` |
| `memory_recall` as verification | `evidence_inspect` + `repo_*` |

Full flow: [`MCP_HAPPY_PATH.md`](./MCP_HAPPY_PATH.md)

### What “hasil” looks like

**`job_status` (contract `job_status/v1`):**

- `status`: `queued` | `running` | `succeeded` | `failed` | `cancelled` | `not_found`
- `terminal` / `stopPolling`: when to stop polling
- `progressEstimated`: if true, **ignore `percent` as completion**
- `workUnits`: `{ completed, total, currentLabel }` when measured
- `lane`: `composer` | `executor`
- `not_found` ≠ success

**`evidence_inspect`:**

- Default `claimClass=current_state` → `maySupportClaim=false`, `mustRevalidate=true`
- `freshness`: `fresh` | `stale_risk` | `historical_only` | `missing`
- `recommendedCheckOrder`: which `repo_*` tools to run next

**`promote_to_evidence(caseId)`:**

- Writes FS evidence + optional `assistant_knowledge` inject
- Does **not** replace live repo checks
- Dual promote: DB executor rows use HTTP promote, not this tool

**`memory_recall`:**

- Hits include: `kind`, `recordClass` (`briefing|decision|continuity|unknown`), `isNewDecision`, `evidenceRefSummary`, `createdAt`, `summary` (≤240), `mayTreatAsPassProof: false` (always, per hit and top-level)
- `isNewDecision=true` only when `recordClass=decision` and content fingerprint is not a prior decision duplicate
- Optional `recordClass` / `title` on `memory_retain` / `memory_checkpoint`; else heuristic (DEC-/C-/keputusan/decide → decision; brief/status/lanjut → briefing; else continuity)
- **Never** treat recall as PASS / current-state proof

**`memory_status`:**

- Counts + outbox lag
- `lastDecisions[]` / `lastBriefings[]` — latest N classified hits for “apa sebelumnya”
- `mayTreatAsPassProof: false`

### Baca memory (PM / agents)

1. `memory_status({ lastN: 5 })` → skim `lastDecisions` + `lastBriefings`
2. `memory_recall({ query?, kind?, limit? })` → search hits with the same readable fields
3. If a hit has `evidenceRefSummary` → `evidence_inspect` then `repo_*` before any “now” claim
4. New milestone → `memory_checkpoint({ content, path|caseId, recordClass?, title? })`
5. Session note → `memory_retain({ content, recordClass?, title? })`
---

## D. Compress danger (kepotong evidence)

### Layers (all set `contextTruncated` + `degraded` when content dropped)

| Layer | Code | Behavior |
|-------|------|----------|
| **G-002** `request_context_compaction` | `context-budget.ts` | Priority trim; banner `[COMPACTED — contextTruncated]` |
| **G-004** tool output budget | `mcp-server.ts` | >12K summarize + artifact; >30K artifact-only pointer |
| **File scan** | `file-scanner.ts` + `context-integrity.ts` | Per-file truncated/summarized/omitted → `clippedPaths` |
| **LLM send slice** | `llm.ts` `prepareLlmContext` | **Head-only** slice to `maxInputTokens*2` chars — **tail dropped silently except flags** |
| **Context lock freeze** | `context-lock.ts` | team_review/execution async: snapshot on disk; runner must load — no mid-run rebuild |
| **PLAN-003 chunking** | tokenizer + chunk path | tiktoken-aware; chunked synthesis signals in compose/synthesize |

### Agent rules when compaction/truncation fires

1. If `contextTruncated: true` or `degraded: true` → **not clean PASS**; do not auto-promote.
2. Verdict `PASS_WITH_GAPS` → treat as gaps present; re-run smaller scope after PM approve.
3. Read `clippedPaths` / `droppedSections` — explicitly re-fetch those files via `repo_read_file` or smaller composer `targets`.
4. Never cite compacted text as complete audit coverage.
5. Async jobs: if snapshot `contextTruncated`, propagate to aggregator; check `contextLock.frozen` + `digest`.

### Residual risks (honest)

- **`file_review` / `batch_audit`**: no full async context freeze — may rebuild live mid-run.
- **LLM head slice**: no tail preservation — long files lose ending (imports, closing braces).
- **Route/mission metadata** may stay live even when pack frozen.
- **`evidenceWorkers`** (if enabled) hit live repo — can diverge from frozen pack.
- **G_CONTEXT doc file** still missing from plans tree — behavior fixed in code, doc gap remains.

---

## E. Patch noise — when files don’t patch and agents waste turns

### Analysis-only vs real patches

| Mode | Executor runs when | Patch applied when |
|------|-------------------|-------------------|
| `team_review` / `execution` | Never (composer only) | Never |
| `batch_audit` read-only | `executor` not set | Never — returns findings + optional `executorTaskPack` |
| `batch_audit` + `prepareExecutorPack=true` | Never | Never — builds `patchPlan` / `executorTaskPack` only |
| `batch_audit` + `executor=true` | Judge `pass`, not degraded, allowedFiles | `executor_pool` one-gate |
| `file_review` | Same gate + per-file judge pass | Same |
| `executor_pool` / `executor_dispatch` | `pmApproved=true` + `allowedFiles` | Direct patches/commands |

**Gate conditions (batch/file):** `finalJudge.verdict === 'pass'`, `degraded !== true`, findings block executor, `allowedFiles` required.

### prepareExecutorPack without apply

Use when PM wants **scope preview** before physical edits:

```json
{
  "mode": "batch_audit",
  "pmApproved": true,
  "prepareExecutorPack": true,
  "includePaths": ["."],
  "patterns": ["*.ts"]
}
```

Returns `executorTaskPack`, `patchPlan`, `consolidatedReport` — **no** `executorResult` unless `executor=true`.

### Noise sources agents chase

- Soft-deprecated **`browser_*`** (12) — only when PM wants browser evidence
- Soft-deprecated **`task_*`** (9) — duplicate mental model vs `job_status`
- **`feedback_rules`** — PM-only; not for default agents
- **`executor_list`** — use `job_status` mode=list
- Large composer JSON in chat — G-004 artifact pointer; read artifact file if needed, don’t paraphrase as fact
- **`pipelineNotes`** / heuristic judge prose — not executable patches

### When NOT to executor

- Signal is MEDIUM/HEAVY and no PM-approved scope yet
- `degraded` or `contextTruncated` on audit result
- Rename/analysis questions → composer only
- >2 files or >30s work → `executor_dispatch` + poll, not sync `executor_pool`
- Dirty repo / outside `allowedFiles` — warnings exist; PM must narrow scope

---

## F. MCP soft-deprecate vs continue

**Live counts:** 72 registered · 23 soft-deprecated · 2 anti-halu Core (never deprecate)

### Soft-deprecate (keep registered — default agents avoid)

| Group | Tools |
|-------|-------|
| Browser | `browser_connect`, `browser_disconnect`, `browser_status`, `browser_get_selected`, `browser_get_selection_by_id`, `browser_get_evidence_by_task`, `browser_get_evidence_by_job`, `browser_screenshot`, `browser_navigate`, `browser_click`, `browser_type`, `browser_read` |
| Task ledger | `task_create`, `task_claim`, `task_release`, `task_update_status`, `task_heartbeat`, `task_get`, `task_list`, `task_append_activity`, `task_reconcile_stale_locks` |
| Other | `executor_list`, `feedback_rules` |

Schema marker: `_meta['hermes/softDeprecated']=true`, often `_meta['hermes/preferTool']='job_status'`.

### Core continue (default agent surface)

**Preflight & scope:** `detect_signal`, `classify_project_context`, `project_ensure`, `project_brief`, `runtime_state`, `action_gate`, `mission_boundary_check`

**Evidence & repo:** `governance_memory_search`, `quiet_decision_lookup`, `reconcile_high_risk`, `code_index_summary`, `registry_lookup`, `registry_overview`, `list_briefs`, `task_index`, `evidence_inspect`, `promote_to_evidence`, all `repo_*` (8)

**Anti-halu Core (never deprecate):** `critique_answer`, `retrieval_failure_message`

**Context & LLM:** `compose_context`, `synthesize_with_role`, `llm_models`, `governance_health_check`, `request_context_compaction`, `record_answer_learning` (PM-gated write)

**Composer & jobs:** `composer_chain`, `parallel_composer_chain`, `job_status`, `cancel_composer_job`, `pm_approve_next_role`

**Executor:** `executor_pool`, `executor_dispatch`

**Memory Phase 4:** `memory_retain`, `memory_checkpoint`, `memory_recall`, `memory_status`, `memory_forget_plan`, `memory_forget_apply`

**Misc:** `get_pending_notifications`, `reconcile_high_risk`, …

### Memory_* usage rules

| Tool | When |
|------|------|
| `memory_retain` | Explicit continuity note — optional `recordClass`/`title`; not tool dumps |
| `memory_checkpoint` | After evidence exists; pointer must resolve; optional `recordClass`/`title` |
| `memory_recall` | Start of session orientation — read `recordClass`/`isNewDecision`/`summary`; then verify with repo/inspect |
| `memory_status` | Ops + `lastDecisions`/`lastBriefings` for “apa sebelumnya” |
| `memory_forget_*` | Only if `HERMES_MEMORY_FORGET_ENABLED=true`; plan then apply |

### Power-user legacy pollers (registered, prefer facade)

- `parallel_composer_status` → prefer `job_status`
- `executor_status` → prefer `job_status`
- `executor_list` → prefer `job_status` mode=list

---

## G. Graphify vs Hermes memory

Graphify and `memory_*` both help agents orient on a project, but they are **different layers** — not duplicates.

| | **Graphify** | **Hermes `memory_*`** |
|---|-------------|------------------------|
| **Question** | “How is the code structured / connected?” | “What were we doing last session?” |
| **Storage** | FS `projects/<slug>/runtime/graphify/graph.json` (+ report/tree) | Postgres `memory_records` / `memory_outbox` |
| **Nodes** | Code entities (routes, services, call edges) | No graph — turn/checkpoint rows only |
| **PM use today** | Dashboard **Build Graphify** + MCP `graphify_status` / `graphify_query` (structure; never PASS; never write `memory_*`) | MCP `memory_recall` / `memory_checkpoint` (continuity) |
| **Trust** | Stale-risk snapshot; rebuild on demand | `mayTreatAsPassProof: false` always |
| **In `governance_memory_search`?** | **No** (not a default search source) | Optional `includeMemoryTurns` (default false) |
| **Auto-retain hook** | **No** | Selective `post_tool` whitelist only |

**Precedence (D-14):** live `repo_*` > decisions > promoted evidence > curated knowledge > plans > `memory_turn` > LLM.general. Graphify sits **beside** live code for architecture/flow questions but **below** `repo_*` for current-state claims.

**Safe layering:**

```text
repo_* (now)  →  Graphify query (structure, stale-risk)  →  governance_memory_search / promote  →  memory_* (resume only)
```

**Do not:** auto-write Graphify query results to `memory_retain`; auto-promote `graph.json`; treat graph nodes as checkpoint evidence without `evidence_inspect` + composer case.

**Future Graphify work (code graph / retrieval MCP tools) is compatible** with memory OS if it stays FS sidecar + read-only. Full triad write-up: `projects/hermes/runtime/evidence/mcp-os-audit/2026-08-06-triad/K_GRAPHIFY_VS_MEMORY_OVERLAP.md`.

---

## Refs

- [`MCP_HAPPY_PATH.md`](./MCP_HAPPY_PATH.md)
- [`MCP_TOOL_ROUTING_GUIDE.md`](./MCP_TOOL_ROUTING_GUIDE.md)
- [`MCP_SURFACE_VS_PLAN.md`](./MCP_SURFACE_VS_PLAN.md)
- [`MCP_MEMORY_MIGRATION_OPS.md`](./MCP_MEMORY_MIGRATION_OPS.md)
- [`../plans/TRIAD_AUDIT_SYNTHESIS.md`](../plans/TRIAD_AUDIT_SYNTHESIS.md)
- [`../plans/achieved/HERMES_MCP_EVIDENCE_MEMORY_OS_PLAN.md`](../plans/achieved/HERMES_MCP_EVIDENCE_MEMORY_OS_PLAN.md)
- Chronalyn: https://github.com/l1lchucky/hermes-memory-router
