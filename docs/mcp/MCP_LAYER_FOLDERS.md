# MCP Layer Folders — one-pager

**Canonical project tree under Hermes** (agent-owned; do not invent alternate dumps).

```text
projects/<slug>/
  nous-workspace/                      # agent plans / state (WORKSPACE.md, plans/, achieved/, INDEX_EVIDENCE.md)
  runtime/evidence/                    # proof artifacts (composer, executor, tool-outputs, jobs)
  runtime/evidence/smoke/              # optional: Graphify/Memory smoke packs (keep triad audits separate)
  runtime/evidence/context-snapshots/  # composer async freeze packs (dispatch-time only)
  runtime/graphify/                    # code graph scan ONLY (graph.json, report, tree, ignore.generated)
  test/                                # agent-owned test runners/scripts
```

Hermes human index: `projects/hermes/nous-workspace/INDEX_EVIDENCE.md`.  
Skill: `skills/governance/hermes-workspace/SKILL.md`.

## Role rules (hard)

| Path | Owns | Does **not** own |
|------|------|------------------|
| `nous-workspace/` | Plans, WORKSPACE state, achieved MD | Evidence JSON, chat dumps, graphs |
| `runtime/evidence/` | Promoted/proof artifacts, composer registry, advisor/jobs outputs | Memory turns, Graphify scans |
| `runtime/evidence/context-snapshots/` | Frozen pack(+scan) for async composer | Live memory, graph scans |
| `runtime/graphify/` | Code-structure graph artifacts from Graphify scan | Chat logs, `memory_*` dumps, plans |
| **Postgres `memory_records`** | Continuity turns + checkpoints (pointers) | Filesystem chat dump folders |

**Memory lives in Postgres `memory_records` / `memory_outbox` — NOT a folder of chat dumps.**  
Never write memory/chat JSON into `runtime/graphify/`. Never treat Graphify `graph.json` as PASS / current-state proof without `repo_*`.

## Bootstrap

Call `project_ensure({ slug })` first — it scaffolds the dirs above (idempotent). Do not mkdir/guess manually.

## Precedence reminder

`live_code (repo_*)` > decisions > promoted evidence > curated knowledge > plan_md > memory_turn > llm_general  
Graphify output = stale-risk structure sidecar; below live `repo_*` for “what’s on disk now”.

## Refs

- AGENTS.md §15 · `project-ensure.ts` · `graphify.ts` · `context-lock.ts` · `memory-hybrid.ts`  
- Overlap note: `projects/hermes/runtime/evidence/mcp-os-audit/2026-08-06-triad/K_GRAPHIFY_VS_MEMORY_OVERLAP.md`
