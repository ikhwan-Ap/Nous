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

## Rules

- Keep skills project-agnostic; no SmartPOS-only facts.
- Use `risk: high` for RBAC, tenant, stock, payment, schema, auth, secrets, migrations.
- High-risk skills can guide read-only analysis only; PM gate still controls action.
- Prefer short, specific skills over generic dumps.
- Selection must dedupe and fit context budget after injection.
- `roles` is optional; use it only when a skill is specifically useful for `planner`, `reviewer`, `audit`, `qa`, or executor-adjacent review.
- Anti-hallucination must always be included or explicitly superseded by stricter project governance.
