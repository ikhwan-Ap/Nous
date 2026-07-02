# MCP Tool Routing Guide

Quick reference for Hermes MCP tool selection.

## Decision Tree

```
Question/Task
├── Need code changes applied?
│   └── YES → executor_pool (pmApproved + allowedFiles required)
├── Need multi-file review with per-file verdict?
│   └── YES → task_swarm (targets = file list)
├── Need multiple role perspectives on same question?
│   └── YES → parallel_composer_chain (roles array)
├── Need project-wide forensics/audit scan?
│   └── YES → parallel_composer_chain (mode=batch_audit)
└── Simple single-role question?
    └── YES → composer_chain (role = architect|planner|reviewer|audit)
```

## Tool Summary

| Tool | Primary Use | Input | Output |
|------|------------|-------|--------|
| composer_chain | Single role analysis | question + role | LLM response + suggestions |
| parallel_composer_chain | Multi-role team review | question + roles[] | Aggregated results |
| task_swarm | Per-file granular review | question + targets[] | Per-file verdicts |
| executor_pool | Apply code changes | patches[] OR task + externalWorkers | Applied changes + judge |

## Anti-Patterns

- DON'T use executor_pool for analysis (use composer tools)
- DON'T use composer_chain when you need multiple perspectives (use parallel)
- DON'T use parallel_composer_chain for per-file granularity (use task_swarm)
- DON'T use task_swarm for project-wide questions (use parallel batch_audit)

## Signal-Based Routing (from AGENTS.md)

- SIGNAL_LIGHT → Direct answer, no tools needed
- SIGNAL_MEDIUM → compose_context + synthesize_with_role
- SIGNAL_HEAVY → composer_chain (single role)
- SIGNAL_CRITICAL → parallel_composer_chain (multi-role)
- SIGNAL_MECHANICAL → executor_pool (PM-gated)

## executor_pool Modes

| Mode | Flag | Behavior |
|------|------|----------|
| Direct patches | patches[] provided | Apply exact text replacements |
| Edit-then-diff | externalWorkers=true | OpenCode edits, git diff captured, Worker Judge validates |

## Executor Safety

1. pmApproved=true REQUIRED
2. allowedFiles[] defines boundary (max 50 files)
3. Worker Judge checks all changes within boundary
4. Changes outside allowedFiles auto-reverted
