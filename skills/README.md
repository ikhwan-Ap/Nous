# Hermes Skill Format

Skills are reusable context packs for LLM work. They are not executors and must not grant write/command permission.

## Required shape

```md
---
name: short-kebab-name
description: When this skill should be injected
applyTo:
  - coding
  - review
risk: low|medium|high
roles:
  - planner
  - reviewer
---

Skill instructions here.
```

## Workspace layers + memory

- `skills/governance/hermes-workspace/SKILL.md` — folder map (nous-workspace / evidence / graphify / Postgres memory), tools, do-nots. Pair with `docs/mcp/MCP_LAYER_FOLDERS.md` + `projects/<slug>/nous-workspace/INDEX_EVIDENCE.md` (hermes).
- `skills/governance/hermes-memory/SKILL.md` — retain vs checkpoint, evidence_inspect before truth, auto-hook (`HERMES_MEMORY_AUTO_HOOK`) vs manual. Never treat recall as PASS; never dump memory into `runtime/graphify/`.

## Rules

- Keep skills project-agnostic; no SmartPOS-only facts.
- Use `risk: high` for RBAC, tenant, stock, payment, schema, auth, secrets, migrations.
- High-risk skills can guide read-only analysis only; PM gate still controls action.
- Prefer short, specific skills over generic dumps.
- Selection must dedupe and fit context budget after injection.
- `roles` is optional; use it only when a skill is specifically useful for `planner`, `reviewer`, `audit`, `qa`, or executor-adjacent review.
- Anti-hallucination must always be included or explicitly superseded by stricter project governance.
