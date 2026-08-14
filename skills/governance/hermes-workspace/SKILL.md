---
name: hermes-workspace
description: Hermes project layer map — where nous-workspace, evidence, graphify, and Postgres memory live; which MCP tools to call; what not to mix. Inject when scaffolding projects, filing proof, or choosing graphify vs memory vs evidence.
applyTo:
  - hermes
  - governance
  - workspace
risk: low
roles:
  - planner
  - audit
---

# Hermes Workspace Layers

Authority: root `AGENTS.md` → this skill → thinner skills (`hermes-memory`).  
One-pager: `docs/mcp/MCP_LAYER_FOLDERS.md`.  
Hermes evidence map: `projects/hermes/nous-workspace/INDEX_EVIDENCE.md`.

## Folder map (`projects/<slug>/`)

```text
nous-workspace/           # plans, WORKSPACE.md, achieved/, INDEX_EVIDENCE.md (hermes)
runtime/evidence/         # proof: audits, smoke, composer, executor, jobs, context-snapshots
runtime/evidence/smoke/   # optional: Graphify/Memory smoke packs (not inside triad noise)
runtime/graphify/         # code graph ONLY (graph.json + build/fixture notes)
# Memory = Postgres memory_records / memory_outbox — NOT a dump folder
```

| Path | Call / write | Never |
|------|--------------|-------|
| `nous-workspace/` | Plans, WORKSPACE state, INDEX | `graph.json`, raw evidence JSON, chat dumps |
| `runtime/evidence/` | Proof MD/JSON after composer/executor/smoke | Memory turns as “truth”, Graphify scans |
| `runtime/graphify/` | Graphify build / fixture `graph.json` | Memory/chat JSON, plans, PASS claims |
| Postgres memory | `memory_*` continuity | Treat as PASS / current-state |

Bootstrap: `project_ensure({ slug })` — do not mkdir/guess.

## Tools by layer

| Need | Tools |
|------|-------|
| Scaffold project dirs | `project_ensure` |
| Code structure (stale-risk) | `graphify_status`, `graphify_query` |
| Proof freshness | `evidence_inspect` (then `repo_*` for “now”) |
| Continuity | `memory_retain`, `memory_checkpoint`, `memory_recall`, `memory_status` |
| Live current-state | `repo_status`, `repo_diff_*`, `repo_read_file`, … |

Precedence: **`repo_*` live > `graphify_*` structure > `evidence_inspect` > `memory_*`**.

## Graphify vs memory vs evidence

| | Graphify | Evidence | Memory |
|--|----------|----------|--------|
| What | Code-structure scan | Proof artifacts on disk | Continuity turns + checkpoint pointers |
| Where | `runtime/graphify/` | `runtime/evidence/` | Postgres |
| PASS proof? | **No** (`mayTreatAsPassProof=false`) | Only after inspect + live revalidate | **No** |
| Write into graphify? | yes (scan only) | **no** | **no** |

## Do NOT

- Write memory/chat dumps into `runtime/graphify/`
- Put `graph.json` under `nous-workspace/`
- Treat Graphify or memory recall as live PASS / “file is still like that”
- Scatter smoke JSON next to triad audit prose without updating `INDEX_EVIDENCE.md`
- Skip `detect_signal` / worker-first lanes for analyze/execute

## Hermes quick links

- Index: `projects/hermes/nous-workspace/INDEX_EVIDENCE.md`
- Triad audits: `projects/hermes/runtime/evidence/mcp-os-audit/2026-08-06-triad/`
- Smoke: `projects/hermes/runtime/evidence/smoke/`
- Graphify: `projects/hermes/runtime/graphify/` (+ `SMOKE_FIXTURE_README.md` if fixture)
- Memory skill: `skills/governance/hermes-memory/SKILL.md`
