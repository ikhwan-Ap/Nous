---
name: nous-lifecycle
description: Coordinate governed project work through the neutral Nous lifecycle contracts while Claude Code owns execution, permissions, agents, cancellation, and worktrees.
applyTo:
  - governance
  - planning
  - coding
  - review
risk: medium
roles:
  - planner
  - reviewer
  - audit
  - qa
---

# Nous Lifecycle

Nous is a lifecycle sidecar, not an execution host. PostgreSQL owns lifecycle authority; Claude Code owns Agent/Workflow execution, permissions, cancellation, and worktrees.

## Authority order

1. System/developer instructions and the active repository's `AGENTS.md`.
2. Live repository/runtime state through `repo`.
3. Graphify structure through `graph` (orientation only).
4. Fresh, resolving proof through `evidence`.
5. Bounded continuity through `memory` (never PASS proof).

Do not create a second implementation plan. Use the active `projects/<slug>/nous-workspace/` plan and register bounded evidence pointers there.

## Delivery channels

| Channel | Owns | Never owns |
| --- | --- | --- |
| Skill | Procedure, work-shape selection, active plan/task/capsule | Runtime authority or execution |
| Hook | Fast, bounded, redacted host facts | LLM, Graphify, Omni, achievement, retention |
| MCP | Explicit data/control boundary | Autonomous agent loop |
| Worker | Deterministic projection, invalidation, milestones, retention | PM decisions or host permissions |
| PostgreSQL | Event ledger and lifecycle projections | Raw transcripts, prompts, stdout/stderr |

## Neutral contracts

Default agent: `authorize_action`, `workspace`, `authority`, `answer_guard`, `repo`, `graph`, `evidence`, `memory`, `orchestrate`, `job_status`.

Diagnostic only: `route_request`. Trusted host adapter only: `submit_result`.

Legacy branded tools are compatibility-only behind an explicitly selected legacy surface. There is no mandatory first MCP call on the neutral surface.

## Procedure

1. **Orient.** Read `projects/<slug>/nous-workspace/WORKSPACE.md`. Use `workspace` for bounded summary/tasks/briefs and `memory` only for continuity hints.
2. **Verify.** Use `repo` for every current-state claim. Use `graph` for source-location hints; never cite it as PASS. Inspect an `evidence` pointer before relying on it.
3. **Authorize.** Core policy always applies. Use `authorize_action` when an explicit explanation or dry run is useful. A blocked or approval-required action does not execute.
4. **Shape work.** Choose `direct|research|debug|design|implementation|review`, then apply the matching Claude Code/Superpowers procedure. Input length affects context budget, not risk classification.
5. **Plan once.** Use `orchestrate` to validate a bounded host-owned plan: declared capabilities, dependency DAG, scopes, acceptance, stop conditions, and host-owned isolation. `orchestrate` does not dispatch or execute.
6. **Execute natively.** Claude Code creates agents/workflows/worktrees. Parallel mutations require disjoint declared write scopes; unknown or overlapping scopes run serially. Subagents inspect live source inside their frozen capsule scope.
7. **Submit facts.** A subagent returns bounded structured facts or `needs_context`. Only the trusted host adapter uses `submit_result`; it never submits a transcript or marks achievement.
8. **Observe.** Hooks append bounded redacted events. Use `job_status` for polling; progress percentages are not completion proof.
9. **Project.** Deterministic workers advance lifecycle state, invalidation, workspace projection, milestones, and retention. Do not manually move plans to `achieved/` or promote continuity memory.
10. **Close honestly.** Acceptance closes only from current deterministic evidence with no blocker or open approval. `answer_guard`, Graphify, memory, and Omni cannot close acceptance.

## Context and result boundaries

- A task capsule carries project/plan/run/generation/task identity, declared scope, acceptance, stop conditions, and at most five bounded references.
- Missing authority or needed scope returns `needs_context`; only the coordinator may issue a revised capsule.
- Reject stale plan version, generation, lease epoch, capsule digest, dependency fingerprint, or out-of-scope results.
- Store summaries, digests, and pointers—not raw source bodies, prompts, transcripts, stdout/stderr, credentials, or hidden reasoning.

## Memory, Graphify, and Omni

- Meaningful lifecycle transitions may create one bounded milestone record. Routine reads, polls, grep, and unchanged state create none.
- A checkpoint is a new provenance-bound record. Recall still requires live revalidation.
- Graphify owns replaceable source structure. Lifecycle annotations stay in PostgreSQL and remain hints.
- Omni is an optional disabled leaf-worker experiment, not a hook or MCP tool. Raw output stays authoritative; any missing required signal rejects distilled output. Never run `omni init`.

## Failure posture

If MCP or PostgreSQL is unavailable, disclose degraded lifecycle support, preserve host execution safety, and continue only where live repository evidence and host permissions allow. Never infer migration state, fabricate project binding, fall through to a developer database, or claim completion from documentation alone.

## Related skills

- `../nous-workspace/SKILL.md` — filesystem layer map.
- `../nous-memory/SKILL.md` — bounded continuity and checkpoint semantics.
- `references/composer-analysis-patterns.md` — legacy Composer compatibility only; not the default neutral execution path.
