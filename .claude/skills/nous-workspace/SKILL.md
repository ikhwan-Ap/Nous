---
name: nous-workspace
description: Keep Nous plans, evidence, Graphify output, and PostgreSQL continuity in their separate project-scoped layers.
applyTo:
  - governance
  - workspace
risk: low
roles:
  - planner
  - audit
---

# Nous Workspace Layers

Follow the primary `../nous-lifecycle/SKILL.md` procedure and the active repository's `AGENTS.md`.

## Project layout

```text
projects/<slug>/
├── nous-workspace/
│   ├── WORKSPACE.md
│   ├── plans/
│   ├── achieved/
│   └── INDEX_EVIDENCE.md
└── runtime/
    ├── evidence/
    └── graphify/
```

PostgreSQL stores lifecycle authority and continuity memory. The filesystem is a readable, repairable projection.

| Layer | Contains | Must not contain |
| --- | --- | --- |
| `nous-workspace/` | Active/achieved plan projections and bounded pointers | Raw runs, graph files, chat dumps |
| `runtime/evidence/` | Final bounded proof artifacts and manifests | Credentials, transcripts, raw stdout/stderr |
| `runtime/graphify/` | Replaceable source graph output | Lifecycle authority, memory, PASS claims |
| PostgreSQL | Events, projections, decisions, bounded memory | Raw source bodies or model transcripts |

## Neutral workspace procedure

1. Use `workspace` modes `summary|tasks|briefs` for orientation.
2. `workspace.ensure` is a hidden protected mutation. Use it only for an explicitly authorized new-project bootstrap; never as a routine read.
3. Verify current repository facts through `repo`.
4. Use `graph` only for source-structure hints.
5. Use `evidence` to inspect freshness and resolution before citing proof.
6. Use `memory` for bounded recall/status/checkpoint operations; it never proves current state.
7. Submit bounded result/evidence pointers to the active plan. Do not manually move a plan to `achieved/`; the achievement and workspace-projection workers own that transition.

## Rules

- Keep exactly one active implementation plan.
- Never scatter a second plan tree under tool- or plugin-specific folders.
- Raw/intermediate agent output stays local and is not canonical evidence.
- Missing files, stale Graphify, expired evidence, or unavailable PostgreSQL produce an honest degraded/missing state—not invented state.
- Generated project skills, when available, are disposable projections and cannot become authority.
