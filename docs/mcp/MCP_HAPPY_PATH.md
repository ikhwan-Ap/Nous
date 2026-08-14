# Hermes MCP — Agent Happy Path (one page)

**Product direction (kanon plan):** [`HERMES_LIVING_ORCHESTRATION_PLAN.md`](./HERMES_LIVING_ORCHESTRATION_PLAN.md) — living lifecycle, skill/hook/MCP split, SoT tool counts. This happy path may lag until that plan is executed.

**Contract truth:** `REGISTERED_TOOL_COUNT` = **74** · soft-deprecate set size = **23** · `PRODUCTION_READY` = **PARTIAL** (not YES without PM sign-off)

Use this when starting or continuing work on a project via `hermes-governance`.

## Flow

```txt
1. NEW PROJECT (or unsure tree exists)
   → project_ensure({ slug, displayName?, sourceRoot?, manualOverride? })
   → use returned paths / nextTools; do not mkdir/guess

2. SIGNAL + SCOPE
   → detect_signal(question)   # honor lane + oneLiner + preferredTools / avoidDirectLlm
   → classify_project_context(question)   # subjectProject / answerMode
   → project_brief()                      # ≤500-token summary first

3. WORK (by lane) — WORKER-FIRST
   chat     → answer direct OR compose_context + synthesize_with_role  # single Q&A only
   analyze  → composer_chain | parallel_composer_chain  # NOT synthesize; gates if in preferredTools
   execute  → executor_pool / executor_dispatch (PM-gated)
   Escalate multi-file review / audits / “selesaikan fitur” off chat → analyze/execute
   # Internal tiers still returned: LIGHT|MEDIUM→chat, HEAVY|CRITICAL→analyze, MECHANICAL→execute

4. ASYNC JOBS
   → dispatch=true or executor_dispatch → record jobId
   → poll job_status({ jobId }) only (ignore legacy statusTool)
   → stop on terminal / stopPolling; not_found ≠ success
   → if progressEstimated=true, do not treat percent as completion

5. STRUCTURE (optional — Graphify sidecar; never PASS proof)
   → graphify_status({ projectSlug? })   # exists? lastBuiltAt? freshness fresh|stale_risk|missing
   → graphify_query({ projectSlug?, path|prefix|folder|keyword?, limit? })
     mayTreatAsPassProof=false; soft-fail + nextStep if not built
   → Build first via Dashboard → Build Graphify (or POST /api/projects/build-graphify)
   → Layering: repo_* live > graphify_query structure > evidence_inspect > memory_*
   → NEVER write graph output into memory_* / promote_to_evidence

6. EVIDENCE
   → evidence_inspect({ caseId|path|artifactId, claimClass? })
     default claimClass=current_state → maySupportClaim=false
   → promote_to_evidence(caseId) only when still needed (dual promote: case MCP vs DB HTTP)
   → current-state claims: revalidate with repo_* after inspect

7. MEMORY (continuity only — never PASS / current-state proof)
   → memory_checkpoint({ content, path|caseId|artifactId, ... })
     pointer must resolve via evidence_inspect
   → memory_recall(...) for session continuity only (mayTreatAsPassProof=false)
   → optional: memory_retain for normal turns; forget tools default OFF
```

## Worker-first (heavy work)

| Lane | Allowed path | Forbidden substitute |
|------|--------------|----------------------|
| `analyze` | `composer_chain` / `parallel_composer_chain` (gates when in preferredTools) | `synthesize_with_role` or `compose_context` alone |
| `execute` | `executor_pool` / `executor_dispatch` | Chat essay / direct LLM “selesaikan fitur” |
| `chat` | `compose_context` + `synthesize_with_role` (1 perspective) or direct answer | Same tools for multi-file audit/feature — escalate |

`detect_signal` / `compose_context` return `lane` + `oneLiner` + `preferredTools` + `avoidDirectLlm` — follow them. Internal 5-tier enum unchanged.

## Complete pipeline deliverable (not a chat essay)

Full work product for HEAVY/CRITICAL/MECHANICAL:

1. `job_status({ jobId })` → terminal status (+ `workUnits` when present)
2. Artifacts under `projects/<slug>/runtime/evidence/` (case / dispatch paths from job result)
3. `evidence_inspect` on the case/path/artifact (freshness; current_state → revalidate with `repo_*`)
4. Optional: `memory_checkpoint` with a resolvable evidence pointer (continuity only — not PASS proof)

Do **not** treat a long chat synthesis as the completion artifact.

## Do / Don't

| Do | Don't |
|----|-------|
| Call `project_ensure` before scaffolding a new slug | Hand-mkdir `nous-workspace` |
| Route HEAVY+ via composer/executor workers | Use `synthesize_with_role` for audits / multi-file / feature finish |
| Poll `job_status` | Treat `not_found` or estimated `%` as done |
| Inspect then promote; revalidate live for “now” | Cite old promote/memory as current state |
| Use `graphify_query` for structure hints after `graphify_status` | Treat graph nodes as PASS / invent graph if missing / auto-retain to `memory_*` |
| Checkpoint with a resolvable evidence pointer | Treat `memory_recall` as PASS proof |
| Keep anti-halu Core: `critique_answer`, `retrieval_failure_message` | Soft-deprecate those two |

## Ops prerequisite (memory_*)

Apply Postgres migration before live `memory_*` writes succeed:

→ [`MCP_MEMORY_MIGRATION_OPS.md`](./MCP_MEMORY_MIGRATION_OPS.md)

## Memory (continuity — expanded)

| Step | Tool | Honesty |
|------|------|---------|
| Normal handoff note | `memory_retain({ content, recordClass?, title? })` | Not evidence; class heuristic or explicit |
| Milestone after promote/audit | `memory_checkpoint({ content, caseId\|path, recordClass?, title? })` | Rejects if pointer fails `evidence_inspect` |
| Session orientation | `memory_recall({ query?, limit? })` | Hits: `kind`, `recordClass`, `isNewDecision`, `evidenceRefSummary`, `summary`≤240; **`mayTreatAsPassProof=false`** |
| Ops / “apa sebelumnya” | `memory_status({ lastN? })` | `lastDecisions[]` + `lastBriefings[]` — still not PASS proof |

### Baca memory

1. `memory_status` → read `lastDecisions` / `lastBriefings`
2. `memory_recall` for search; ignore as verification
3. Revalidate any evidence pointer with `evidence_inspect` + `repo_*`

**Not shipped:** automatic `post_tool` → retain (Chronalyn bans raw tools; we have no hook writer yet).

Full policy vs Chronalyn + IDE setup: [`MCP_MEMORY_HOOKS_IDE_ADAPTER_GUIDE.md`](./MCP_MEMORY_HOOKS_IDE_ADAPTER_GUIDE.md)

## Compress / truncation (expanded)

If any result has `contextTruncated: true`, `degraded: true`, or verdict `PASS_WITH_GAPS`:

1. Do **not** auto-promote or claim clean PASS.
2. Read `clippedPaths` / compaction `droppedSections`.
3. Re-run with smaller `targets`, higher `maxFileChars` / `maxContextChars`, or PM-approved split — after PM ok.
4. Spot-check dropped files with `repo_read_file` / `repo_diff_*`.
5. Large tool JSON may be artifact-only (G-004) — open artifact path, do not cite summary as full output.

`request_context_compaction` and LLM send slice both set honesty flags — never silent middle-drop.

## Patch / executor (expanded)

| Intent | Call |
|--------|------|
| Audit only | `batch_audit` / `file_review` without `executor` |
| Scope preview | `prepareExecutorPack=true` (no patches applied) |
| Physical edit | `executor=true` or `executor_pool` / `executor_dispatch` with `pmApproved`, `allowedFiles`, `approvalScope` |

Executor runs only when judge `pass`, **not** `degraded`, findings allow, files listed. Analysis-first; executor-last.

## Graphify (structure — real MCP)

| Step | Tool | Honesty |
|------|------|---------|
| Check build | `graphify_status({ projectSlug? })` | `exists`, `lastBuiltAt`, paths, `freshness`; `mayTreatAsPassProof=false` |
| Query nodes | `graphify_query({ folder\|prefix\|path\|keyword?, limit? })` | Capped nodes/edges; soft-fail + `nextStep` if missing |
| Build (outside MCP) | Dashboard **Build Graphify** or `POST /api/projects/build-graphify` | Artifacts under `projects/<slug>/runtime/graphify/` |

Layering write-up: [`K_GRAPHIFY_VS_MEMORY_OVERLAP.md`](../../projects/hermes/runtime/evidence/mcp-os-audit/2026-08-06-triad/K_GRAPHIFY_VS_MEMORY_OVERLAP.md).

## Refs

- Routing detail: [`MCP_TOOL_ROUTING_GUIDE.md`](./MCP_TOOL_ROUTING_GUIDE.md)
- Surface vs plan: [`MCP_SURFACE_VS_PLAN.md`](./MCP_SURFACE_VS_PLAN.md)
- Gate: [`../plans/HERMES_MCP_PRODUCTION_READY_GATE.md`](../plans/HERMES_MCP_PRODUCTION_READY_GATE.md)
- Master plan: [`../plans/achieved/HERMES_MCP_EVIDENCE_MEMORY_OS_PLAN.md`](../plans/achieved/HERMES_MCP_EVIDENCE_MEMORY_OS_PLAN.md)
