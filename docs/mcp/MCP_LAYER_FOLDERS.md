# MCP Layer Folders — one-pager

**Canonical project tree under Nous** (agent-owned; do not invent alternate dumps).

```text
projects/<slug>/
  nous-workspace/          # readable plan/state/index files
  runtime/evidence/        # bounded proof artifacts and pointers
  runtime/graphify/        # replaceable source-structure output
  test/                    # project-owned acceptance helpers
```

Nous human index: `projects/nous/nous-workspace/INDEX_EVIDENCE.md`.
Skill: `skills/governance/nous-workspace/SKILL.md`.

## Role rules (hard)

| Path | Owns | Does **not** own |
|------|------|------------------|
| `nous-workspace/` | Plans, WORKSPACE state, achieved MD | Evidence JSON, chat dumps, graphs |
| `runtime/evidence/` | Bounded proof artifacts and pointers | Memory turns, Graphify scans, raw worker output |
| `runtime/graphify/` | Code-structure graph artifacts from Graphify scan | Chat logs, `memory_*` dumps, plans |
| **Postgres `memory_records`** | Continuity turns + checkpoints (pointers) | Filesystem chat dump folders |

**Memory lives in Postgres `memory_records` / `memory_outbox` — NOT a folder of chat dumps.**  
Never write memory/chat JSON into `runtime/graphify/`. Never treat Graphify `graph.json` as PASS / current-state proof without `repo_*`.

## Bootstrap

The neutral `workspace` contract exposes bounded orientation. Its hidden trusted `ensure` mode scaffolds a valid new-project workspace; ordinary callers do not create folders manually.

## Precedence reminder

`live repo > Graphify structure > inspected evidence > memory continuity`. Graphify remains a stale-risk structure sidecar and never proves acceptance.

## Refs

- `AGENTS.md`
- `skills/governance/nous-workspace/SKILL.md`
- `docs/architecture/NOUS_LIVING_ARCHITECTURE.md`
